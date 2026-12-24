//! The docs view of a loaded model: one port-neutral document, the facts every documentation
//! page reads and what the model explorer draws (`docs/features/docs-view.md`).
//!
//! The Rust port of TypeScript's `buildDocsView` (`@metaobjectsdev/metadata`,
//! `src/docs-view/build.ts`), held to the same bytes by `fixtures/explorer-conformance/`. It
//! reads the model the loader built and resolved, and re-derives none of it: ids and pages from
//! the effective tree walked once in declaration order ([`Tree::children`], the order the
//! effective canonical serializer writes); inheritance from a child whose parent is another
//! node; references from the loader's own resolution ([`reference_targets`], the node an
//! `extends` bound); claims through the rules the requirement gate uses.
//!
//! Three optional inputs add what the model does not hold, each as parsed JSON and each left
//! out when absent or malformed: the `meta verify --format json` payload, the generation
//! manifest (`path → { generatedBy, sourceNode }`) and the routes (`[{ node, method, path }]`).
//! The result is deterministic: [`serialize`] gives the same bytes for the same inputs.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

use serde_json::{Map, Value, json};

use crate::json::{js_quote, to_js_compact, to_js_pretty};
use crate::loader::{is_ref_bearing_attr, reference_targets, split_child_tail};
use crate::naming::{NamingRegistry, PhysicalNaming};
use crate::node::{NodeId, PACKAGE_SEP, Tree};
use crate::parser::TYPE_OBJECT;
use crate::serializer::normalize;
use crate::validate::util::ObjectIndex;

/// Bumped when a field changes meaning or is removed.
pub const FORMAT: &str = "metaobjects-docs-view/1";

const TYPE_REQUIREMENT: &str = "requirement";
const TYPE_TEMPLATE: &str = "template";
const TYPE_FIELD: &str = "field";
const SUBTYPE_FUNCTIONAL: &str = "functional";
const SUBTYPE_ARCHITECTURAL: &str = "architectural";
const EXTENDS: &str = "extends";
const ATTR_IS_ABSTRACT: &str = "isAbstract";
const ATTR_IS_ARRAY: &str = "isArray";
const ATTR_TITLE: &str = "title";
const ATTR_DESCRIPTION: &str = "description";
const ATTR_SUMMARY: &str = "summary";
const ATTR_LEVEL: &str = "level";
const ATTR_STATUS: &str = "status";
const ATTR_DISPOSITION: &str = "disposition";
const ATTR_TRACKED_BY: &str = "trackedBy";
const ATTR_STATEMENT: &str = "statement";
const ATTR_COUNTEREXAMPLE: &str = "counterexample";
const ATTR_IMPLEMENTED_BY: &str = "implementedBy";
/// The requirement statuses, in declaration order (the order the view counts them in).
const STATUSES: &[&str] = &["planned", "live", "partial", "retired"];
/// The level from which a requirement links the model (`requirement.*` `@level` 4).
const LEVEL_OBJECT: i64 = 4;
const CODE_OBJECT_UNCLAIMED: &str = "WARN_REQUIREMENT_OBJECT_UNCLAIMED";
const DOT: &str = ".";
const NUL: &str = "\u{0}";

/// The file's bytes: two-space JSON, as `JSON.stringify(view, null, 2)`, and one trailing
/// newline.
pub fn serialize(view: &Value) -> String {
    let mut out = to_js_pretty(view);
    out.push('\n');
    out
}

/// What the explorer app's model script carries besides its stamp, as compact JSON
/// (`JSON.stringify({ title, footer, texts, templates, view })`), texts and templates in key
/// order. Its SHA-256 is the stamp ([`model_script`]).
pub fn model_payload(
    title: &str,
    footer: &str,
    texts: &BTreeMap<String, String>,
    templates: &BTreeMap<String, String>,
    view: &Value,
) -> String {
    let strings = |m: &BTreeMap<String, String>| {
        Value::Object(
            m.iter()
                .map(|(k, v)| (k.clone(), Value::String(v.clone())))
                .collect::<Map<String, Value>>(),
        )
    };
    let mut rest = Map::new();
    rest.insert("title".into(), Value::String(title.into()));
    rest.insert("footer".into(), Value::String(footer.into()));
    rest.insert("texts".into(), strings(texts));
    rest.insert("templates".into(), strings(templates));
    rest.insert("view".into(), view.clone());
    to_js_compact(&Value::Object(rest))
}

/// The explorer app's data script, `window.MO_MODEL = {"stamp":...,<payload>};` and a newline:
/// the bytes TypeScript's `explorerModelScript` writes. `stamp` is the first 16 hex digits of
/// the SHA-256 of `payload` ([`model_payload`]).
pub fn model_script(stamp: &str, payload: &str) -> String {
    let body = payload.strip_prefix('{').unwrap_or(payload);
    format!(
        "window.MO_MODEL = {{\"stamp\":{},{body};\n",
        js_quote(stamp)
    )
}

/// The stamp file the open app polls, `window.MO_STAMP = "<stamp>";` and a newline.
pub fn stamp_script(stamp: &str) -> String {
    format!("window.MO_STAMP = {};\n", js_quote(stamp))
}

/// Build the docs view of the model at `root`. `verify`, `manifest` and `routes` are optional;
/// a malformed one only leaves its part out.
pub fn build(
    tree: &Tree,
    root: NodeId,
    verify: Option<&Value>,
    manifest: Option<&Value>,
    routes: Option<&Value>,
) -> Value {
    build_with_naming(
        tree,
        root,
        verify,
        manifest,
        routes,
        &NamingRegistry::builtin(),
        &PhysicalNaming::default(),
    )
}

/// [`build`] with the project's physical naming (the `naming` block of
/// `.metaobjects/config.json`), which names the tables and columns of the `storage` section.
pub fn build_with_naming(
    tree: &Tree,
    root: NodeId,
    verify: Option<&Value>,
    manifest: Option<&Value>,
    routes: Option<&Value>,
    registry: &NamingRegistry,
    naming: &PhysicalNaming,
) -> Value {
    Build::new(tree, root, registry, naming).run(verify, manifest, routes)
}

mod storage;

// ---- the walk ------------------------------------------------------------------------------

/// A node as walked: where it sits, and the ids and pages it gets. Indexes are into
/// [`Build::walked`].
struct Walked {
    node: NodeId,
    id: String,
    plain: String,
    top: usize,
    parent: Option<usize>,
    direct: Option<usize>,
    requirement: Option<usize>,
    order: usize,
    canonical: bool,
    declared_on: Option<NodeId>,
    anchor: String,
    path: String,
    children: Vec<usize>,
    address: String,
}

/// One row of the verify payload's requirement ledger.
struct Ledger {
    digest: String,
    verdict: String,
    diagnostics: Vec<Value>,
    sup_ref: String,
    sup_resolves: bool,
    sup_target: String,
    has_sup: bool,
}

struct Build<'t> {
    registry: &'t NamingRegistry,
    naming: &'t PhysicalNaming,
    tree: &'t Tree,
    root: NodeId,
    objects: ObjectIndex,
    walked: Vec<Walked>,
    tops: Vec<usize>,
    by_id: HashMap<String, usize>,
    canonical: HashMap<NodeId, usize>,
    by_plain: HashMap<String, usize>,
    requirements: Vec<usize>,
}

impl<'t> Build<'t> {
    fn new(
        tree: &'t Tree,
        root: NodeId,
        registry: &'t NamingRegistry,
        naming: &'t PhysicalNaming,
    ) -> Self {
        let mut b = Self {
            registry,
            naming,
            tree,
            root,
            objects: ObjectIndex::build(tree, root),
            walked: Vec::new(),
            tops: Vec::new(),
            by_id: HashMap::new(),
            canonical: HashMap::new(),
            by_plain: HashMap::new(),
            requirements: Vec::new(),
        };
        b.walk();
        b
    }

    fn walk(&mut self) {
        let top_level: Vec<NodeId> = self.tree.children(self.root).to_vec();
        // Top-level nodes of different types may share a package and a name. The object keeps
        // the plain id, since every reference in the model names an object, else the first
        // declared; each other one is qualified by its type.
        let mut holder: HashMap<String, NodeId> = HashMap::new();
        for &n in &top_level {
            let id = self.plain_of(n);
            let replace = match holder.get(&id) {
                None => true,
                Some(&held) => {
                    self.tree.node(held).type_name != TYPE_OBJECT
                        && self.tree.node(n).type_name == TYPE_OBJECT
                }
            };
            if replace {
                holder.insert(id, n);
            }
        }
        let mut seen: HashSet<String> = HashSet::new();
        for (i, &n) in top_level.iter().enumerate() {
            self.visit(n, i, None, "", &holder, &mut seen);
        }
        for i in 0..self.walked.len() {
            self.walked[i].path = self.path_of(i);
        }
    }

    fn visit(
        &mut self,
        n: NodeId,
        index: usize,
        parent: Option<usize>,
        req_prefix: &str,
        holder: &HashMap<String, NodeId>,
        seen: &mut HashSet<String>,
    ) {
        let node = self.tree.node(n);
        let name = node.name.as_str();
        let (mut id, plain) = match parent {
            None => {
                let plain = if name.is_empty() {
                    format!("#{index}")
                } else {
                    self.plain_of(n)
                };
                let mut id = plain.clone();
                let held = holder.get(&plain).copied();
                if !name.is_empty()
                    && held != Some(n)
                    && held.is_none_or(|h| self.tree.node(h).type_name != node.type_name)
                {
                    id = qualified(&plain, self.tree, n);
                }
                (id, plain)
            }
            Some(p) => {
                let pw = &self.walked[p];
                if name.is_empty() {
                    (
                        format!("{}#{index}", pw.id),
                        format!("{}#{index}", pw.plain),
                    )
                } else {
                    (
                        format!("{}{DOT}{name}", pw.id),
                        format!("{}{DOT}{name}", pw.plain),
                    )
                }
            }
        };
        // The first sibling of a name keeps the plain id; a later one of another type is
        // qualified by type.
        if parent.is_some() && !name.is_empty() && seen.contains(&id) {
            id = qualified(&id, self.tree, n);
        }
        assert!(
            !seen.contains(&id),
            "docs view: two nodes share the id \"{id}\" — the model names two siblings alike"
        );
        seen.insert(id.clone());
        let is_req = node.type_name == TYPE_REQUIREMENT;
        let address = if is_req {
            if req_prefix.is_empty() {
                name.to_string()
            } else {
                format!("{req_prefix}{DOT}{name}")
            }
        } else {
            req_prefix.to_string()
        };
        let inherited = parent.is_some_and(|p| node.parent != Some(self.walked[p].node));
        let me = self.walked.len();
        let (top, direct, requirement, canonical) = match parent {
            None => (me, None, is_req.then_some(me), true),
            Some(p) => {
                let pw = &self.walked[p];
                let direct = if pw.parent.is_none() {
                    Some(me)
                } else {
                    pw.direct
                };
                let requirement = if is_req { Some(me) } else { pw.requirement };
                (pw.top, direct, requirement, pw.canonical && !inherited)
            }
        };
        let anchor = if direct == Some(me) {
            member_anchor(self.tree, n, name, index)
        } else {
            String::new()
        };
        self.walked.push(Walked {
            node: n,
            id: id.clone(),
            plain: plain.clone(),
            top,
            parent,
            direct,
            requirement,
            order: index,
            canonical,
            declared_on: if inherited { node.parent } else { None },
            anchor,
            path: String::new(),
            children: Vec::new(),
            address: if is_req {
                address.clone()
            } else {
                String::new()
            },
        });
        self.by_id.insert(id, me);
        let top_w = &self.walked[top];
        if top_w.id == top_w.plain && !self.by_plain.contains_key(&plain) {
            self.by_plain.insert(plain, me);
        }
        if canonical {
            self.canonical.insert(n, me);
        }
        match parent {
            None => self.tops.push(me),
            Some(p) => self.walked[p].children.push(me),
        }
        if is_req {
            self.requirements.push(me);
        }
        let kids: Vec<NodeId> = self.tree.children(n).to_vec();
        for (i, k) in kids.into_iter().enumerate() {
            self.visit(k, i, Some(me), &address, holder, seen);
        }
    }

    fn path_of(&self, w: usize) -> String {
        let walked = &self.walked[w];
        if let Some(r) = walked.requirement {
            let r = &self.walked[r];
            let top = self.walked[r.top].node;
            return format!(
                "requirements/{}/{}.html",
                package_dir(&self.package_of(top)),
                page_stem(&r.address)
            );
        }
        let top = &self.walked[walked.top];
        let tn = self.tree.node(top.node);
        let qualifier = format!("[{}.{}]", tn.type_name, tn.sub_type);
        let typed = if top.id.ends_with(&qualifier) {
            format!(".{}-{}", tn.type_name, tn.sub_type)
        } else {
            String::new()
        };
        let page = format!(
            "model/{}/{}{typed}.html",
            package_dir(&self.package_of(top.node)),
            page_stem(&tn.name)
        );
        match walked.direct {
            None => page,
            Some(d) => format!("{page}#{}", self.walked[d].anchor),
        }
    }

    /// The package of the top-level node holding `n`, as every reference resolves in it.
    fn package_of(&self, n: NodeId) -> String {
        self.tree.effective_package(self.tree.top_level_of(n))
    }

    fn plain_of(&self, n: NodeId) -> String {
        let pkg = self.package_of(n);
        let name = &self.tree.node(n).name;
        if pkg.is_empty() {
            name.clone()
        } else {
            format!("{pkg}{PACKAGE_SEP}{name}")
        }
    }

    fn link(&self, w: usize) -> Value {
        let walked = &self.walked[w];
        let node = self.tree.node(walked.node);
        let label = if walked.requirement == Some(w) {
            let title = str_attr(self.tree, walked.node, ATTR_TITLE);
            if title.is_empty() {
                node.name.clone()
            } else {
                title
            }
        } else if walked.top == w {
            node.name.clone()
        } else {
            let top = &self.walked[walked.top];
            format!(
                "{}{}",
                self.tree.node(top.node).name,
                &walked.id[top.id.len()..]
            )
        };
        json!({
            "label": label,
            "id": walked.id,
            "path": walked.path,
            "kind": format!("{}.{}", node.type_name, node.sub_type),
            "unresolved": false,
        })
    }

    fn link_to(&self, n: Option<NodeId>, text: &str) -> Value {
        match n.and_then(|n| self.canonical.get(&n)) {
            Some(&w) => self.link(w),
            None => unresolved(text),
        }
    }

    /// The link a reference value lands on: the owner's row for the member its dotted tail
    /// names, else the owner the loader bound. A nested node the loader bound is the target
    /// itself: its tail is used up.
    fn ref_link(&self, owner: Option<NodeId>, value: &str) -> Value {
        let Some(owner) = owner else {
            return unresolved(value);
        };
        let bound = self.canonical.get(&owner).copied();
        if let Some(bound) = bound.filter(|&w| self.walked[w].top != w) {
            return self.link(bound);
        }
        let tail = split_child_tail(value).1;
        let row = (!tail.is_empty())
            .then(|| {
                self.by_plain
                    .get(&format!("{}{tail}", self.plain_of(owner)))
            })
            .flatten();
        match row {
            Some(&w) => self.link(w),
            None => self.link_to(Some(owner), value),
        }
    }

    // ---- the build ---------------------------------------------------------------------

    fn run(
        &self,
        verify_in: Option<&Value>,
        manifest: Option<&Value>,
        routes_in: Option<&Value>,
    ) -> Value {
        let mut ledger = ledger_rows(verify_in);
        let has_verify = ledger.is_some();
        let verify = verify_in.and_then(Value::as_object);

        // ── Requirements: claims first, since nodes and members list them. ──
        let mut claims_on: HashMap<usize, Vec<Value>> = HashMap::new();
        let mut req_links: HashMap<usize, Vec<Value>> = HashMap::new();
        let mut req_targets: HashMap<usize, Vec<usize>> = HashMap::new();
        for &r in &self.requirements {
            let rn = self.walked[r].node;
            let referrer_pkg = self.package_of(rn);
            let mut links = Vec::new();
            let mut targets = Vec::new();
            for reference in string_list(self.tree.attr(rn, ATTR_IMPLEMENTED_BY)) {
                let (owner, path) = split_member_ref(&reference);
                let node = self.resolve_claim_target(owner, &referrer_pkg);
                let member = match node {
                    Some(n) if !path.is_empty() => resolve_member(self.tree, n, &path),
                    other => other,
                };
                let key = match node {
                    None => String::new(),
                    Some(n) if path.is_empty() => self.plain_of(n),
                    Some(n) => format!("{}{DOT}{}", self.plain_of(n), path.join(DOT)),
                };
                let w = member.and_then(|_| self.by_plain.get(&key).copied());
                let Some(w) = w else {
                    links.push(req_link(&reference, false, unresolved(&reference)));
                    continue;
                };
                links.push(req_link(&reference, true, self.link(w)));
                targets.push(w);
                let claim = json!({
                    "requirement": self.link(r),
                    "member": if self.walked[w].top == w { String::new() } else { self.member_path(w) },
                    "status": attr_text(self.tree, rn, ATTR_STATUS),
                    "level": level_of(self.tree, rn).map_or(Value::Null, Value::from),
                });
                // The claim is on the top-level node and on every member down to the one it names.
                let mut x = Some(w);
                while let Some(i) = x {
                    claims_on.entry(i).or_default().push(claim.clone());
                    x = self.walked[i].parent;
                }
            }
            req_links.insert(r, links);
            req_targets.insert(r, targets);
        }

        // ── Files and routes. ──
        let mut files_of: HashMap<usize, BTreeMap<String, Vec<String>>> = HashMap::new();
        let manifest = manifest.and_then(Value::as_object);
        if let Some(m) = manifest {
            for (path, entry) in m {
                let Some(entry) = entry.as_object() else {
                    continue;
                };
                let Some(source) = string_of(entry, "sourceNode") else {
                    continue;
                };
                let Some(&w) = self.by_plain.get(source) else {
                    continue;
                };
                files_of
                    .entry(self.walked[w].top)
                    .or_default()
                    .entry(
                        string_of(entry, "generatedBy")
                            .unwrap_or_default()
                            .to_string(),
                    )
                    .or_default()
                    .push(path.clone());
            }
        }
        let mut routes_of: HashMap<usize, BTreeMap<String, Value>> = HashMap::new();
        let routes_in = routes_in.and_then(Value::as_array);
        if let Some(rs) = routes_in {
            for r in rs {
                let Some(r) = r.as_object() else {
                    continue;
                };
                let (Some(node), Some(method), Some(path)) = (
                    string_of(r, "node"),
                    string_of(r, "method"),
                    string_of(r, "path"),
                ) else {
                    continue;
                };
                let Some(&w) = self.by_plain.get(node) else {
                    continue;
                };
                let method = js_upper(method);
                routes_of.entry(self.walked[w].top).or_default().insert(
                    format!("{path}{NUL}{method}"),
                    json!({ "method": method, "path": path }),
                );
            }
        }

        // ── Advisories. ──
        let mut advisories = Vec::new();
        let mut unclaimed_ids: HashSet<String> = HashSet::new();
        let rows = verify
            .filter(|_| has_verify)
            .and_then(|v| v.get("requirements"))
            .and_then(Value::as_object)
            .and_then(|r| r.get("rows"))
            .and_then(Value::as_array);
        for d in rows.into_iter().flatten() {
            let Some(d) = d.as_object() else {
                continue;
            };
            let node = string_of(d, "node").unwrap_or_default();
            let subject = if node.is_empty() {
                Value::Null
            } else {
                match self.by_plain.get(node) {
                    Some(&w) => self.link(self.walked[w].top),
                    None => unresolved(node),
                }
            };
            let code = string_of(d, "code").unwrap_or_default();
            if code == CODE_OBJECT_UNCLAIMED
                && let Some(id) = subject.get("id").and_then(Value::as_str)
            {
                unclaimed_ids.insert(id.to_string());
            }
            advisories.push(json!({
                "code": code,
                "path": string_of(d, "path").unwrap_or_default(),
                "subject": subject,
                "severity": string_of(d, "severity").unwrap_or_default(),
                "source": string_of(d, "source").unwrap_or_default(),
                "message": string_of(d, "message").unwrap_or_default(),
            }));
        }

        // ── Members and references. ──
        let mut refs_from: HashMap<usize, Vec<Value>> = HashMap::new();
        let mut nodes: Vec<Value> = Vec::new();
        let mut node_refs: HashMap<usize, Vec<Value>> = HashMap::new();
        for &t in &self.tops {
            let tn = self.walked[t].node;
            let (attrs, attr_refs) = self.attrs_of(tn);
            let ext = self.extends_link(tn);
            let members: Vec<Value> = self.walked[t]
                .children
                .iter()
                .map(|&c| self.member(c, &claims_on, &mut refs_from))
                .collect();
            let member_groups = group_members(members);
            let mut all: Vec<Value> = Vec::new();
            if is_resolved(&ext) {
                all.push(reference(EXTENDS, Value::Null, ext.clone()));
            }
            for (name, link) in attr_refs {
                all.push(reference(&name, Value::Null, link));
            }
            self.below(t, &refs_from, &mut all);

            let mut files = Vec::new();
            let mut file_count = 0usize;
            if let Some(by_gen) = files_of.get(&t) {
                for (generated_by, paths) in by_gen {
                    let mut paths = paths.clone();
                    paths.sort();
                    file_count += paths.len();
                    files.push(json!({ "generatedBy": generated_by, "paths": paths }));
                }
            }
            let routes: Vec<Value> = routes_of
                .get(&t)
                .map(|m| m.values().cloned().collect())
                .unwrap_or_default();
            let claims = claims_on.get(&t).cloned().unwrap_or_default();
            let walked = &self.walked[t];
            let node = self.tree.node(tn);
            let counts = json!({
                "members": walked.children.len(),
                "refs": all.len(),
                "referencedBy": 0,
                "claims": claims.len(),
                "files": file_count,
                "routes": routes.len(),
            });
            nodes.push(json!({
                "id": walked.id,
                "name": node.name,
                "package": self.package_of(tn),
                "type": node.type_name,
                "subType": node.sub_type,
                "order": walked.order,
                "path": walked.path,
                "title": str_attr(self.tree, tn, ATTR_TITLE),
                "description": str_attr(self.tree, tn, ATTR_DESCRIPTION),
                "summary": str_attr(self.tree, tn, ATTR_SUMMARY),
                "abstract": is_abstract(self.tree, tn),
                "extends": ext,
                "attrs": attrs,
                "memberGroups": member_groups,
                "refs": all.clone(),
                "referencedBy": [],
                "claims": claims,
                "files": files,
                "routes": routes,
                "unclaimed": unclaimed_ids.contains(&walked.id),
                "counts": counts,
            }));
            node_refs.insert(t, all);
        }

        // referencedBy: every reference into a top-level node (or a member of it) from another one.
        let mut incoming: HashMap<String, BTreeMap<String, Value>> = HashMap::new();
        for &t in &self.tops {
            for r in node_refs.get(&t).into_iter().flatten() {
                let target = &r["target"];
                let target_id = target["id"].as_str().unwrap_or_default();
                let Some(&tw) = self.by_id.get(target_id) else {
                    continue;
                };
                if self.walked[tw].top == t {
                    continue;
                }
                let via = &r["via"];
                let attr = r["attr"].as_str().unwrap_or_default();
                let via_id = via.get("id").and_then(Value::as_str).unwrap_or_default();
                let key = [self.walked[t].id.as_str(), attr, via_id, target_id].join(NUL);
                incoming
                    .entry(self.walked[self.walked[tw].top].id.clone())
                    .or_default()
                    .insert(
                        key,
                        json!({ "attr": attr, "from": self.link(t), "via": via, "target": target }),
                    );
            }
        }
        for n in &mut nodes {
            let id = n["id"].as_str().unwrap_or_default().to_string();
            if let Some(by) = incoming.get(&id) {
                let by: Vec<Value> = by.values().cloned().collect();
                n["counts"]["referencedBy"] = Value::from(by.len());
                n["referencedBy"] = Value::Array(by);
            }
        }
        nodes.sort_by(|a, c| id_of(a).cmp(id_of(c)));

        // ── The requirement list, flat, in document order. ──
        let mut req_children: HashMap<usize, Vec<usize>> = HashMap::new();
        for &r in &self.requirements {
            if let Some(p) = self.req_parent(r) {
                req_children.entry(p).or_default().push(r);
            }
        }
        let mut reqs: Vec<Value> = Vec::new();
        for &r in &self.requirements {
            let rw = &self.walked[r];
            let rn = rw.node;
            let pkg = self.package_of(rn);
            let qualified_path = qualify(&pkg, &rw.address);
            let row = ledger
                .as_mut()
                .and_then(|l| l.get_mut(&qualified_path))
                .and_then(VecDeque::pop_front);
            let mut chain = Vec::new();
            let mut p = self.req_parent(r);
            while let Some(x) = p {
                chain.insert(0, x);
                p = self.req_parent(x);
            }
            let mut sub = Vec::new();
            subtree(r, &req_children, &mut sub);
            let linked: Vec<usize> = sub
                .iter()
                .copied()
                .filter(|&x| {
                    let xn = self.walked[x].node;
                    let level = level_of(self.tree, xn);
                    level.unwrap_or(0) >= LEVEL_OBJECT
                        || (level.is_none()
                            && !string_list(self.tree.attr(xn, ATTR_IMPLEMENTED_BY)).is_empty())
                })
                .collect();
            let counted = if linked.is_empty() { vec![r] } else { linked };
            let statuses: Vec<String> = counted
                .iter()
                .map(|&x| attr_text(self.tree, self.walked[x].node, ATTR_STATUS))
                .filter(|s| !s.is_empty())
                .collect();
            let mut target_tops: BTreeMap<String, usize> = BTreeMap::new();
            for &x in &sub {
                for &w in req_targets.get(&x).into_iter().flatten() {
                    let top = self.walked[w].top;
                    target_tops
                        .entry(self.walked[top].id.clone())
                        .or_insert(top);
                }
            }
            let children = req_children.get(&r).cloned().unwrap_or_default();
            let superseded_by = match &row {
                Some(row) if row.has_sup => {
                    let target = (!row.sup_target.is_empty())
                        .then(|| {
                            self.requirements.iter().copied().find(|&x| {
                                let xw = &self.walked[x];
                                qualify(&self.package_of(xw.node), &xw.address) == row.sup_target
                            })
                        })
                        .flatten();
                    req_link(
                        &row.sup_ref,
                        row.sup_resolves,
                        target.map_or_else(|| unresolved(&row.sup_ref), |t| self.link(t)),
                    )
                }
                _ => Value::Null,
            };
            let link = self.link(r);
            reqs.push(json!({
                "id": rw.id,
                "name": self.tree.node(rn).name,
                "label": link["label"],
                "path": rw.path,
                "address": rw.address,
                "package": pkg,
                "qualifiedPath": qualified_path,
                "subType": self.tree.node(rn).sub_type,
                "level": level_of(self.tree, rn).map_or(Value::Null, Value::from),
                "status": attr_text(self.tree, rn, ATTR_STATUS),
                "disposition": attr_text(self.tree, rn, ATTR_DISPOSITION),
                "statement": str_attr(self.tree, rn, ATTR_STATEMENT),
                "counterexample": str_attr(self.tree, rn, ATTR_COUNTEREXAMPLE),
                "title": str_attr(self.tree, rn, ATTR_TITLE),
                "description": str_attr(self.tree, rn, ATTR_DESCRIPTION),
                "trackedBy": string_list(self.tree.attr(rn, ATTR_TRACKED_BY)),
                "depth": chain.len(),
                "parent": chain.last().map_or(Value::Null, |&p| self.link(p)),
                "breadcrumbs": chain.iter().map(|&x| self.link(x)).collect::<Vec<_>>(),
                "children": children.iter().map(|&x| self.link(x)).collect::<Vec<_>>(),
                "implementedBy": req_links.get(&r).cloned().unwrap_or_default(),
                "supersededBy": superseded_by,
                "inLedger": row.is_some(),
                "verdict": row.as_ref().map_or("", |r| r.verdict.as_str()),
                "digest": row.as_ref().map_or("", |r| r.digest.as_str()),
                "diagnostics": row.as_ref().map_or_else(Vec::new, |r| r.diagnostics.clone()),
                "rollup": status_counts(&statuses),
                "rollupTotal": statuses.len(),
                "belowCount": sub.len() - 1,
                "childCount": children.len(),
                "targets": target_tops.values().map(|&w| self.link(w)).collect::<Vec<_>>(),
                "targetCount": target_tops.len(),
            }));
        }

        // ── Packages, counts, slices. ──
        let pkg_names: BTreeSet<&str> = nodes.iter().map(package_of_view).collect();
        let mut packages = Vec::new();
        for name in &pkg_names {
            let mut groups: BTreeMap<String, Value> = BTreeMap::new();
            let mut count = 0usize;
            for n in nodes.iter().filter(|n| package_of_view(n) == *name) {
                count += 1;
                let type_name = n["type"].as_str().unwrap_or_default();
                let sub_type = n["subType"].as_str().unwrap_or_default();
                let g = groups
                    .entry(format!("{type_name}.{sub_type}"))
                    .or_insert_with(|| {
                        json!({ "type": type_name, "subType": sub_type, "count": 0, "nodes": [] })
                    });
                g["count"] = Value::from(g["count"].as_u64().unwrap_or(0) + 1);
                if let Some(&w) = self.by_id.get(id_of(n))
                    && let Some(arr) = g["nodes"].as_array_mut()
                {
                    arr.push(self.link(w));
                }
            }
            packages.push(json!({
                "name": name,
                "count": count,
                "groups": groups.into_values().collect::<Vec<_>>(),
            }));
        }

        let vc = verify
            .and_then(|v| v.get("requirementCounts"))
            .and_then(Value::as_object);
        let mut all_files: HashSet<&str> = HashSet::new();
        let mut route_count = 0usize;
        for n in &nodes {
            for g in n["files"].as_array().into_iter().flatten() {
                for p in g["paths"].as_array().into_iter().flatten() {
                    all_files.insert(p.as_str().unwrap_or_default());
                }
            }
            route_count += n["routes"].as_array().map_or(0, Vec::len);
        }
        let mut functional = 0usize;
        let mut architectural = 0usize;
        let mut claim_count = 0usize;
        let mut req_statuses = Vec::new();
        for r in &reqs {
            match r["subType"].as_str() {
                Some(SUBTYPE_FUNCTIONAL) => functional += 1,
                Some(SUBTYPE_ARCHITECTURAL) => architectural += 1,
                _ => {}
            }
            req_statuses.push(r["status"].as_str().unwrap_or_default().to_string());
            claim_count += r["implementedBy"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|l| l["resolves"] == Value::Bool(true))
                .count();
        }
        let num = |key: &str| {
            vc.and_then(|o| o.get(key))
                .filter(|v| v.is_number())
                .cloned()
                .unwrap_or(Value::from(0))
        };
        let counts = json!({
            "nodes": nodes.len(),
            "packages": packages.len(),
            "requirements": reqs.len(),
            "functional": functional,
            "architectural": architectural,
            "byStatus": status_counts(&req_statuses),
            "claims": claim_count,
            "files": all_files.len(),
            "routes": route_count,
            "undecided": num("undecided"),
            "coverageMeasured": vc.and_then(|o| o.get("entitiesTotal")).is_some_and(Value::is_number),
            "entitiesClaimed": num("entitiesClaimed"),
            "entitiesTotal": num("entitiesTotal"),
        });
        let slices = self.slices(&nodes, &reqs);
        json!({
            "format": FORMAT,
            "sources": {
                "requirements": has_verify,
                "files": manifest.is_some(),
                "routes": routes_in.is_some(),
            },
            "counts": counts,
            "packages": packages,
            "nodes": nodes,
            "requirements": reqs,
            "advisories": advisories,
            "slices": slices,
            "storage": self.storage(),
        })
    }

    fn slices(&self, nodes: &[Value], reqs: &[Value]) -> Vec<Value> {
        let mut slices = Vec::new();
        let pkgs: BTreeSet<&str> = nodes.iter().map(package_of_view).collect();
        for pkg in pkgs {
            let ids: BTreeSet<String> = nodes
                .iter()
                .filter(|n| package_of_view(n) == pkg)
                .map(|n| id_of(n).to_string())
                .collect();
            slices.push(slice("package", pkg, ids));
        }
        // A requirement with requirements below it: the subtree, each node it claims, and the
        // top-level node holding a claimed member.
        let req_by_id: HashMap<&str, &Value> = reqs.iter().map(|r| (id_of(r), r)).collect();
        for r in reqs {
            if r["childCount"].as_u64().unwrap_or(0) == 0 {
                continue;
            }
            let mut ids = BTreeSet::new();
            self.slice_visit(r, &req_by_id, &mut ids);
            slices.push(slice("requirement", id_of(r), ids));
        }
        // A template: itself and what its own attributes reference.
        for n in nodes {
            if n["type"].as_str() != Some(TYPE_TEMPLATE) {
                continue;
            }
            let mut ids = BTreeSet::new();
            ids.insert(id_of(n).to_string());
            for r in n["refs"].as_array().into_iter().flatten() {
                if !r["via"].is_null() {
                    continue;
                }
                let tid = r["target"]["id"].as_str().unwrap_or_default();
                ids.insert(match self.by_id.get(tid) {
                    Some(&w) => self.walked[self.walked[w].top].id.clone(),
                    None => tid.to_string(),
                });
            }
            slices.push(slice("prompt", id_of(n), ids));
        }
        slices.sort_by(|a, c| id_of(a).cmp(id_of(c)));
        slices
    }

    fn slice_visit(
        &self,
        x: &Value,
        req_by_id: &HashMap<&str, &Value>,
        ids: &mut BTreeSet<String>,
    ) {
        ids.insert(id_of(x).to_string());
        for l in x["implementedBy"].as_array().into_iter().flatten() {
            if l["resolves"] != Value::Bool(true) {
                continue;
            }
            let tid = l["target"]["id"].as_str().unwrap_or_default();
            ids.insert(tid.to_string());
            if let Some(&w) = self.by_id.get(tid) {
                ids.insert(self.walked[self.walked[w].top].id.clone());
            }
        }
        for c in x["children"].as_array().into_iter().flatten() {
            if let Some(child) = req_by_id.get(id_of(c)) {
                self.slice_visit(child, req_by_id, ids);
            }
        }
    }

    fn req_parent(&self, r: usize) -> Option<usize> {
        self.walked[r]
            .parent
            .and_then(|p| self.walked[p].requirement)
    }

    fn below(&self, w: usize, refs_from: &HashMap<usize, Vec<Value>>, all: &mut Vec<Value>) {
        for &c in &self.walked[w].children {
            all.extend(refs_from.get(&c).into_iter().flatten().cloned());
            self.below(c, refs_from, all);
        }
    }

    fn member(
        &self,
        w: usize,
        claims_on: &HashMap<usize, Vec<Value>>,
        refs_from: &mut HashMap<usize, Vec<Value>>,
    ) -> Value {
        let n = self.walked[w].node;
        let (attrs, attr_refs) = self.attrs_of(n);
        let ext = self.extends_link(n);
        let mut own = Vec::new();
        if is_resolved(&ext) {
            own.push(reference(EXTENDS, self.link(w), ext.clone()));
        }
        for (name, link) in attr_refs {
            own.push(reference(&name, self.link(w), link));
        }
        refs_from.insert(w, own.clone());
        let walked = &self.walked[w];
        let node = self.tree.node(n);
        let declared_on = walked.declared_on.map_or(Value::Null, |d| {
            self.link_to(Some(d), &self.tree.node(d).name)
        });
        let children: Vec<usize> = walked.children.clone();
        let members: Vec<Value> = children
            .into_iter()
            .map(|c| self.member(c, claims_on, refs_from))
            .collect();
        json!({
            "id": walked.id,
            "name": node.name,
            "type": node.type_name,
            "subType": node.sub_type,
            "order": walked.order,
            "anchor": walked.anchor,
            "path": walked.path,
            "abstract": is_abstract(self.tree, n),
            "isArray": node.type_name == TYPE_FIELD && is_array(self.tree, n),
            "extends": ext,
            "declaredOn": declared_on,
            "attrs": attrs,
            "refs": own,
            "claims": claims_on.get(&w).cloned().unwrap_or_default(),
            "memberGroups": group_members(members),
        })
    }

    fn extends_link(&self, n: NodeId) -> Value {
        let node = self.tree.node(n);
        let written = node
            .authored_super_ref
            .as_deref()
            .or(node.super_ref.as_deref());
        if node.super_node.is_none() && written.is_none() {
            return Value::Null;
        }
        self.link_to(node.super_node, written.unwrap_or_default())
    }

    /// A node's effective attributes, by name, each value linked where the loader resolved it;
    /// and the links that resolved, in order, as `(attr, link)`.
    fn attrs_of(&self, n: NodeId) -> (Vec<Value>, Vec<(String, Value)>) {
        let type_name = self.tree.node(n).type_name.as_str();
        let effective = self.tree.attrs(n);
        let by_name: BTreeMap<&String, &Value> = effective
            .iter()
            // `isAbstract` and `isArray` are native flags in the view, not attributes.
            .filter(|(k, _)| k.as_str() != ATTR_IS_ABSTRACT && k.as_str() != ATTR_IS_ARRAY)
            .collect();
        let mut attrs = Vec::new();
        let mut refs = Vec::new();
        for (name, raw) in by_name {
            let value = canonical_value(normalize(raw.clone()));
            // Whatever the loader resolved is a reference, whatever the attribute is called. The names
            // only add the references that did NOT resolve, which the view shows as unresolved.
            let layer = self.declaring_layer(n, name);
            let is_ref = is_ref_bearing_attr(type_name, name)
                || layer
                    // ADR-0039: own — `l` is the layer that declares the attr.
                    .and_then(|l| self.tree.own_attr(l, name))
                    .is_some_and(|a| a.resolved_targets.is_some());
            let resolved = if is_ref {
                self.declaring_targets(n, name)
            } else {
                Vec::new()
            };
            let mut values = Vec::new();
            match &value {
                Value::String(text) => {
                    let link = if is_ref {
                        self.ref_link(resolved.first().copied().flatten(), text)
                    } else {
                        Value::Null
                    };
                    if is_resolved(&link) {
                        refs.push((name.clone(), link.clone()));
                    }
                    values.push(attr_value(text, link));
                }
                Value::Array(items) if items.iter().all(Value::is_string) => {
                    for (i, item) in items.iter().enumerate() {
                        let item = item.as_str().unwrap_or_default();
                        let link = if is_ref {
                            self.ref_link(resolved.get(i).copied().flatten(), item)
                        } else {
                            Value::Null
                        };
                        if is_resolved(&link) {
                            refs.push((name.clone(), link.clone()));
                        }
                        values.push(attr_value(item, link));
                    }
                }
                other => values.push(attr_value(&to_js_compact(other), Value::Null)),
            }
            attrs.push(json!({ "name": name, "value": value, "values": values }));
        }
        (attrs, refs)
    }

    /// What the loader bound for `name` on the layer that declares it.
    fn declaring_targets(&self, n: NodeId, name: &str) -> Vec<Option<NodeId>> {
        self.declaring_layer(n, name).map_or_else(Vec::new, |l| {
            reference_targets(self.tree, &self.objects, l, name)
        })
    }

    /// The layer that declares `name` for `n`: its own, else the nearest `extends` ancestor's,
    /// where the loader bound what the reference resolved to.
    fn declaring_layer(&self, n: NodeId, name: &str) -> Option<NodeId> {
        let mut seen = HashSet::new();
        let mut cur = Some(n);
        while let Some(x) = cur {
            if !seen.insert(x) {
                break;
            }
            // ADR-0039: own — locating the layer that declares the attr, walking the super chain.
            if self.tree.own_attr(x, name).is_some() {
                return Some(x);
            }
            cur = self.tree.node(x).super_node;
        }
        None
    }

    /// Resolve the owner of an `@implementedBy` reference ([`resolve_claim_target`]).
    fn resolve_claim_target(&self, owner: &str, referrer_pkg: &str) -> Option<NodeId> {
        resolve_claim_target(self.tree, self.root, &self.objects, owner, referrer_pkg)
    }

    /// A member's id after its top-level node's.
    fn member_path(&self, w: usize) -> String {
        let walked = &self.walked[w];
        let rest = &walked.id[self.walked[walked.top].id.len()..];
        rest.strip_prefix(DOT).unwrap_or(rest).to_string()
    }
}

// ---- helpers -------------------------------------------------------------------------------

/// Resolve the owner of an `@implementedBy` reference: objects first, as every reference
/// resolves; then root-level nodes that are neither objects nor requirements (a
/// `template.prompt` and its siblings). An ambiguous bare name binds nothing. `objects` is the
/// loaded root's [`ObjectIndex`]. The shared-model publisher follows claims with it too.
pub fn resolve_claim_target(
    tree: &Tree,
    root: NodeId,
    objects: &ObjectIndex,
    owner: &str,
    referrer_pkg: &str,
) -> Option<NodeId> {
    if let Some(o) = objects.resolve(owner, referrer_pkg) {
        return Some(o);
    }
    // ADR-0039 own: the root's top-level nodes are its declared children; a root extends nothing.
    let candidates: Vec<NodeId> = tree
        .own_children(root)
        .iter()
        .copied()
        .filter(|&c| {
            let t = &tree.node(c).type_name;
            t != TYPE_OBJECT && t != TYPE_REQUIREMENT
        })
        .collect();
    let key = |c: NodeId| tree.resolution_key(c);
    if owner.contains(PACKAGE_SEP) {
        return candidates.into_iter().find(|&c| key(c) == owner);
    }
    let one = |matches: Vec<NodeId>| (matches.len() == 1).then(|| matches[0]);
    if !referrer_pkg.is_empty() {
        let local = format!("{referrer_pkg}{PACKAGE_SEP}{owner}");
        if let Some(c) = one(candidates
            .iter()
            .copied()
            .filter(|&c| key(c) == local)
            .collect())
        {
            return Some(c);
        }
    }
    one(candidates
        .into_iter()
        .filter(|&c| tree.node(c).name == owner && key(c) == owner)
        .collect())
}

/// Split an `@implementedBy` reference into its owner and its dotted member path, at the first
/// `.` after the last `::`.
fn split_member_ref(r: &str) -> (&str, Vec<String>) {
    let from = r.rfind(PACKAGE_SEP).map_or(0, |i| i + PACKAGE_SEP.len());
    match r[from..].find('.') {
        None => (r, Vec::new()),
        Some(dot) => {
            let (owner, rest) = r.split_at(from + dot);
            (owner, rest[1..].split('.').map(str::to_string).collect())
        }
    }
}

/// Walk dotted member segments by child name from a node, through its effective children.
fn resolve_member(tree: &Tree, n: NodeId, path: &[String]) -> Option<NodeId> {
    let mut cur = n;
    for seg in path {
        cur = tree
            .children(cur)
            .iter()
            .copied()
            .find(|&c| tree.node(c).name == *seg)?;
    }
    Some(cur)
}

fn qualified(id: &str, tree: &Tree, n: NodeId) -> String {
    let node = tree.node(n);
    format!("{id}[{}.{}]", node.type_name, node.sub_type)
}

/// `m-<name>` for a field, `m-<type>-<name>` for anything else, `m-<type>-<order>` with no name.
fn member_anchor(tree: &Tree, n: NodeId, name: &str, order: usize) -> String {
    let t = &tree.node(n).type_name;
    if name.is_empty() {
        format!("m-{t}-{order}")
    } else if t == TYPE_FIELD {
        format!("m-{name}")
    } else {
        format!("m-{t}-{name}")
    }
}

fn package_dir(pkg: &str) -> String {
    if pkg.is_empty() {
        "-root".to_string()
    } else {
        pkg.split(PACKAGE_SEP).collect::<Vec<_>>().join("/")
    }
}

fn page_stem(name: &str) -> String {
    if name.to_lowercase() == "index" {
        format!("{name}.node")
    } else {
        name.to_string()
    }
}

fn qualify(pkg: &str, address: &str) -> String {
    if pkg.is_empty() {
        address.to_string()
    } else {
        format!("{pkg}{PACKAGE_SEP}{address}")
    }
}

/// `@isAbstract` is a declaration-layer marker, never inherited.
fn is_abstract(tree: &Tree, n: NodeId) -> bool {
    // ADR-0039: own — @isAbstract is a declaration-layer marker, never inherited.
    tree.node(n).is_abstract
        || tree.own_attr(n, ATTR_IS_ABSTRACT).map(|a| &a.value) == Some(&Value::Bool(true))
}

fn is_array(tree: &Tree, n: NodeId) -> bool {
    tree.resolved_is_array(n) || tree.attr(n, ATTR_IS_ARRAY) == Some(&Value::Bool(true))
}

/// A string attribute's effective value, `""` when it is absent or not a string.
fn str_attr(tree: &Tree, n: NodeId, name: &str) -> String {
    match tree.attr(n, name) {
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    }
}

/// An attribute's effective value as text (a number as JavaScript prints it), `""` when absent.
fn attr_text(tree: &Tree, n: NodeId, name: &str) -> String {
    match tree.attr(n, name) {
        None | Some(Value::Null) => String::new(),
        Some(v) => crate::json::js_display(v),
    }
}

/// A requirement's `@level`: a number (saturated to 32 bits) or a numeric string.
fn level_of(tree: &Tree, n: NodeId) -> Option<i64> {
    let saturate = |v: i64| v.clamp(i64::from(i32::MIN), i64::from(i32::MAX));
    match tree.attr(n, ATTR_LEVEL)? {
        Value::Number(num) => num
            .as_i64()
            .or_else(|| {
                #[allow(clippy::cast_possible_truncation)]
                num.as_f64().map(|f| f.trunc() as i64)
            })
            .map(saturate),
        Value::String(s) => s.trim().parse::<i64>().ok().map(saturate),
        _ => None,
    }
}

/// A list attribute: a list of strings, or one comma-separated string.
fn string_list(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        Some(Value::String(s)) => s
            .split(',')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

/// JavaScript's `toUpperCase`, locale-independent.
fn js_upper(s: &str) -> String {
    s.to_uppercase()
}

fn unresolved(text: &str) -> Value {
    json!({ "label": text, "id": "", "path": "", "kind": "", "unresolved": true })
}

fn is_resolved(link: &Value) -> bool {
    link.get("unresolved") == Some(&Value::Bool(false))
}

fn req_link(r: &str, resolves: bool, target: Value) -> Value {
    json!({ "ref": r, "resolves": resolves, "target": target })
}

fn reference(attr: &str, via: Value, target: Value) -> Value {
    json!({ "attr": attr, "via": via, "target": target })
}

fn attr_value(text: &str, link: Value) -> Value {
    json!({ "text": text, "link": link })
}

fn id_of(v: &Value) -> &str {
    v["id"].as_str().unwrap_or_default()
}

fn package_of_view(v: &Value) -> &str {
    v["package"].as_str().unwrap_or_default()
}

fn string_of<'a>(o: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    o.get(key).and_then(Value::as_str)
}

fn group_members(members: Vec<Value>) -> Vec<Value> {
    let mut order: Vec<String> = Vec::new();
    let mut groups: HashMap<String, Vec<Value>> = HashMap::new();
    for m in members {
        let t = m["type"].as_str().unwrap_or_default().to_string();
        if !groups.contains_key(&t) {
            order.push(t.clone());
        }
        groups.entry(t).or_default().push(m);
    }
    order
        .into_iter()
        .map(|t| {
            let members = groups.remove(&t).unwrap_or_default();
            json!({ "type": t, "count": members.len(), "members": members })
        })
        .collect()
}

fn status_counts(statuses: &[String]) -> Vec<Value> {
    STATUSES
        .iter()
        .map(|s| json!({ "status": s, "count": statuses.iter().filter(|x| x == s).count() }))
        .collect()
}

fn slice(kind: &str, anchor: &str, ids: BTreeSet<String>) -> Value {
    json!({
        "id": format!("{kind}:{anchor}"),
        "kind": kind,
        "anchor": anchor,
        "nodes": ids.into_iter().collect::<Vec<_>>(),
    })
}

fn subtree(r: usize, req_children: &HashMap<usize, Vec<usize>>, out: &mut Vec<usize>) {
    out.push(r);
    for &c in req_children.get(&r).into_iter().flatten() {
        subtree(c, req_children, out);
    }
}

/// The verify payload's requirement ledger, by qualified path (a path may have more than one
/// row, used in document order); `None` when the payload has no ledger.
fn ledger_rows(verify: Option<&Value>) -> Option<HashMap<String, VecDeque<Ledger>>> {
    let ledger = verify?.as_object()?.get("requirementLedger")?.as_array()?;
    let mut out: HashMap<String, VecDeque<Ledger>> = HashMap::new();
    for raw in ledger {
        let Some(raw) = raw.as_object() else {
            continue;
        };
        let Some(qp) = string_of(raw, "qualifiedPath") else {
            continue;
        };
        let diagnostics = raw
            .get("diagnostics")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_object)
            .map(|d| {
                let f = |k: &str| string_of(d, k).unwrap_or_default();
                json!({
                    "code": f("code"),
                    "severity": f("severity"),
                    "source": f("source"),
                    "message": f("message"),
                })
            })
            .collect();
        let sup = raw
            .get("supersededBy")
            .and_then(Value::as_object)
            .filter(|s| string_of(s, "ref").is_some());
        let sup_str = |k: &str| {
            sup.and_then(|s| string_of(s, k))
                .unwrap_or_default()
                .to_string()
        };
        out.entry(qp.to_string()).or_default().push_back(Ledger {
            digest: string_of(raw, "digest").unwrap_or_default().to_string(),
            verdict: string_of(raw, "verdict").unwrap_or_default().to_string(),
            diagnostics,
            sup_ref: sup_str("ref"),
            sup_resolves: sup.and_then(|s| s.get("resolves")) == Some(&Value::Bool(true)),
            sup_target: sup_str("target"),
            has_sup: sup.is_some(),
        });
    }
    Some(out)
}

/// A value with every object's keys in code-unit order, as the canonical serializer writes them.
fn canonical_value(v: Value) -> Value {
    match v {
        Value::Array(items) => Value::Array(items.into_iter().map(canonical_value).collect()),
        Value::Object(map) => {
            let sorted: BTreeMap<String, Value> = map.into_iter().collect();
            Value::Object(
                sorted
                    .into_iter()
                    .map(|(k, v)| (k, canonical_value(v)))
                    .collect(),
            )
        }
        other => other,
    }
}
