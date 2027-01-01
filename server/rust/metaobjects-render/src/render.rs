//! The render pipeline for `template.*` (FR-004).
//!
//! Resolve the body (inline, or by reference through a [`Provider`]), expand partials ahead
//! of time (cycle-guarded, at most [`MAX_DEPTH`] deep), render the result with this
//! crate's Mustache engine ([`crate::mustache`]) over the payload and its derived accessors,
//! escaping every `{{value}}` for the template's format, then apply the `maxChars` budget,
//! which fails rather than truncates.
//!
//! Expanding partials first gives the same whitespace in every port and keeps cycle
//! detection here. Set-delimiter tags are refused, as the Python renderer refuses them (the C#
//! renderer refuses them only in a template that also uses partials).

use std::collections::HashMap;
use std::fmt;

use serde::Serialize;
use serde_json::Value;

use crate::accessors::with_derived_accessors;
use crate::escapers::{self, FORMAT_TEXT};
use crate::mustache;
use crate::presence::{ERR_VAR_NOT_ON_PAYLOAD, first_missing};
use crate::tags::{self, TagKind};
use crate::verify::{self, PayloadField, VerifyOptions};

/// How deep partials may nest before the render fails.
pub const MAX_DEPTH: usize = 32;

/// File extensions of Jinja templates (ADR-0061), which this renderer does not run.
const JINJA_EXTENSIONS: [&str; 2] = [".jinja", ".j2"];

/// Anything that goes wrong in a render.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderError(pub String);

impl fmt::Display for RenderError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for RenderError {}

fn err<T>(message: impl Into<String>) -> Result<T, RenderError> {
    Err(RenderError(message.into()))
}

/// Resolves a template or partial reference to its text.
pub trait Provider {
    /// The text `reference` names, or `None` when there is none.
    fn resolve(&self, reference: &str) -> Option<String>;

    /// Whether `reference` is a file written for the Jinja engine (ADR-0061), when the
    /// provider knows. `None` (the default) means it does not, and the text is Mustache.
    /// The template drift check refuses a Jinja partial rather than read it as Mustache.
    fn is_jinja(&self, _reference: &str) -> Option<bool> {
        None
    }
}

/// A provider over a fixed map of references to bodies.
#[derive(Debug, Clone, Default)]
pub struct InMemoryProvider {
    entries: HashMap<String, String>,
}

impl InMemoryProvider {
    /// A provider over `entries`.
    #[must_use]
    pub fn new(entries: HashMap<String, String>) -> Self {
        Self { entries }
    }
}

impl Provider for InMemoryProvider {
    fn resolve(&self, reference: &str) -> Option<String> {
        self.entries.get(reference).cloned()
    }
}

/// Where a render's body comes from.
#[derive(Debug, Clone, Copy)]
pub enum Body<'a> {
    /// Inline template text.
    Inline(&'a str),
    /// A reference the provider resolves.
    Ref(&'a str),
}

/// One render call.
pub struct RenderRequest<'a> {
    /// The template body.
    pub body: Body<'a>,
    /// The data the template walks.
    pub payload: &'a Value,
    /// Resolves partials, and the body when it is a reference.
    pub provider: &'a dyn Provider,
    /// One of [`escapers::FORMATS`]; `text` escapes nothing.
    pub format: &'a str,
    /// A fail-closed output budget in characters.
    pub max_chars: Option<usize>,
    /// The payload's field tree. When it is given the body (and its partials) is checked
    /// against it before anything renders, and a variable not on the payload fails the
    /// render instead of rendering blank.
    pub verify: Option<&'a [PayloadField]>,
}

impl<'a> RenderRequest<'a> {
    /// A `text` render of `body` over `payload` with no budget.
    #[must_use]
    pub fn new(body: Body<'a>, payload: &'a Value, provider: &'a dyn Provider) -> Self {
        Self {
            body,
            payload,
            provider,
            format: FORMAT_TEXT,
            max_chars: None,
            verify: None,
        }
    }

    /// The same request in `format`.
    #[must_use]
    pub fn format(mut self, format: &'a str) -> Self {
        self.format = format;
        self
    }

    /// The same request with a `maxChars` budget.
    #[must_use]
    pub fn max_chars(mut self, max_chars: Option<usize>) -> Self {
        self.max_chars = max_chars;
        self
    }

    /// The same request, checked against the payload's field tree before it renders.
    #[must_use]
    pub fn verify(mut self, fields: &'a [PayloadField]) -> Self {
        self.verify = Some(fields);
        self
    }
}

/// Render `request`.
///
/// # Errors
/// An unknown format, an unresolved body or partial, a partial cycle or one nested deeper
/// than [`MAX_DEPTH`], a Jinja partial, a template syntax error, a set-delimiter tag, an
/// interpolated name the payload does not carry (`ERR_VAR_NOT_ON_PAYLOAD`), or output over the `maxChars` budget.
pub fn render(request: &RenderRequest<'_>) -> Result<String, RenderError> {
    if !escapers::is_format(request.format) {
        return err(format!("unknown render format \"{}\"", request.format));
    }
    let body = match request.body {
        Body::Inline(text) => text.to_string(),
        Body::Ref(reference) => {
            refuse_jinja(reference)?;
            match request.provider.resolve(reference) {
                Some(text) => text,
                None => return err(format!("unresolved ref: {reference}")),
            }
        }
    };
    if let Some(fields) = request.verify {
        check_payload(&body, fields, request.provider)?;
    }
    let expanded = pre_expand_partials(&body, request.provider, &mut Vec::new())?;
    let payload = with_derived_accessors(request.payload);
    let found = tags::scan(&expanded).map_err(|e| syntax(&e))?;
    if let Some(name) = first_missing(&found, &payload) {
        return err(format!(
            "render verify failed: {ERR_VAR_NOT_ON_PAYLOAD} ({name})"
        ));
    }
    let out = mustache::render(&expanded, &found, &payload, request.format).map_err(RenderError)?;
    check_budget(out, request.max_chars)
}

/// Render `template` over a serializable payload (a generated payload type, say).
///
/// # Errors
/// The payload does not serialize to JSON, or anything [`render`] refuses.
pub fn render_serialize<T: Serialize>(
    body: Body<'_>,
    payload: &T,
    provider: &dyn Provider,
    format: &str,
    max_chars: Option<usize>,
) -> Result<String, RenderError> {
    let value = serde_json::to_value(payload)
        .map_err(|e| RenderError(format!("payload does not serialize: {e}")))?;
    render(&RenderRequest {
        body,
        payload: &value,
        provider,
        format,
        max_chars,
        verify: None,
    })
}

/// One rendered part of a generated render helper: the body it names, the format it is
/// escaped for, its budget, and the payload field tree it is checked against.
#[derive(Debug, Clone, Copy)]
pub struct Part<'a> {
    pub reference: &'a str,
    pub format: &'a str,
    pub max_chars: Option<usize>,
    pub fields: &'a [PayloadField],
}

/// Render one [`Part`] over a serializable payload. This is the call a generated render
/// helper makes: the body is checked against the payload's field tree first, so a template
/// edited (or served by another provider) since the helper was generated fails here rather
/// than rendering a blank where a field used to be.
///
/// # Errors
/// The payload does not serialize, the body names a variable the payload lacks, or anything
/// [`render`] refuses.
pub fn render_part<T: Serialize>(
    payload: &T,
    provider: &dyn Provider,
    part: &Part<'_>,
) -> Result<String, RenderError> {
    let value = serde_json::to_value(payload)
        .map_err(|e| RenderError(format!("payload does not serialize: {e}")))?;
    render(&RenderRequest {
        body: Body::Ref(part.reference),
        payload: &value,
        provider,
        format: part.format,
        max_chars: part.max_chars,
        verify: Some(part.fields),
    })
}

/// One object-key rename between serde's JSON wire key (`@jsonName`, ADR-0079) and the model
/// field name used by Mustache templates and XML replies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyMap {
    /// The key name present on the input `serde_json::Value`.
    pub from: &'static str,
    /// The key name to emit on the remapped `serde_json::Value`.
    pub to: &'static str,
    /// Nested key maps for a `field.object` (single or array) or `field.map` of value objects.
    pub nested: &'static [KeyMap],
    /// Whether this field is a `field.map` (whose object values are mapped rather than the map keys).
    pub is_map: bool,
}

pub(crate) fn remap_value(value: &mut Value, entries: &[KeyMap]) {
    if entries.is_empty() {
        return;
    }
    match value {
        Value::Object(map) => {
            let old = std::mem::take(map);
            let mut rebuilt = serde_json::Map::with_capacity(old.len());
            for (k, mut v) in old {
                if let Some(entry) = entries.iter().find(|e| e.from == k) {
                    if !entry.nested.is_empty() {
                        if entry.is_map {
                            if let Value::Object(inner) = &mut v {
                                for val in inner.values_mut() {
                                    remap_value(val, entry.nested);
                                }
                            }
                        } else {
                            remap_value(&mut v, entry.nested);
                        }
                    }
                    rebuilt.insert(entry.to.to_string(), v);
                } else {
                    rebuilt.insert(k, v);
                }
            }
            *map = rebuilt;
        }
        Value::Array(items) => {
            for item in items {
                remap_value(item, entries);
            }
        }
        _ => {}
    }
}

/// Render one [`Part`] over a serializable payload whose generated struct carries `@jsonName`
/// renames, remapping serialized JSON wire keys back to model field names before Mustache
/// verification and rendering.
///
/// # Errors
/// The payload does not serialize, the body names a variable the payload lacks, or anything
/// [`render`] refuses.
pub fn render_part_mapped<T: Serialize>(
    payload: &T,
    provider: &dyn Provider,
    part: &Part<'_>,
    key_map: &[KeyMap],
) -> Result<String, RenderError> {
    let mut value = serde_json::to_value(payload)
        .map_err(|e| RenderError(format!("payload does not serialize: {e}")))?;
    remap_value(&mut value, key_map);
    render(&RenderRequest {
        body: Body::Ref(part.reference),
        payload: &value,
        provider,
        format: part.format,
        max_chars: part.max_chars,
        verify: Some(part.fields),
    })
}

/// What an `email` template renders to: the subject and HTML body always, the text body
/// when the template declares one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmailDocument {
    pub subject: String,
    pub html_body: String,
    pub text_body: Option<String>,
}

/// The run-time drift check: every finding but an unused required slot (a warning) fails.
fn check_payload(
    body: &str,
    fields: &[PayloadField],
    provider: &dyn Provider,
) -> Result<(), RenderError> {
    let options = VerifyOptions {
        provider: Some(provider),
        ..VerifyOptions::default()
    };
    let drift: Vec<String> = verify::verify(body, fields, &options)
        .into_iter()
        .filter(|e| e.code != verify::ERR_REQUIRED_SLOT_UNUSED)
        .map(|e| format!("{} ({})", e.code, e.path))
        .collect();
    if drift.is_empty() {
        Ok(())
    } else {
        err(format!("render verify failed: {}", drift.join(", ")))
    }
}

fn check_budget(out: String, max_chars: Option<usize>) -> Result<String, RenderError> {
    if let Some(cap) = max_chars {
        let len = out.chars().count();
        if len > cap {
            return err(format!("render exceeded maxChars budget: {len} > {cap}"));
        }
    }
    Ok(out)
}

fn refuse_jinja(reference: &str) -> Result<(), RenderError> {
    if JINJA_EXTENSIONS.iter().any(|ext| reference.ends_with(ext)) {
        return err(format!(
            "\"{reference}\" is a Jinja template (ADR-0061); the Rust renderer runs Mustache only"
        ));
    }
    Ok(())
}

fn syntax(e: &tags::SyntaxError) -> RenderError {
    RenderError(format!("template syntax error: {e}"))
}

fn pre_expand_partials(
    text: &str,
    provider: &dyn Provider,
    stack: &mut Vec<String>,
) -> Result<String, RenderError> {
    if stack.len() >= MAX_DEPTH {
        return err(format!(
            "partial depth exceeded {MAX_DEPTH} (chain: {})",
            stack.join(" -> ")
        ));
    }
    let found = tags::scan(text).map_err(|e| syntax(&e))?;
    if found.iter().any(|t| t.kind == TagKind::Delimiters) {
        return err("set-delimiter tags ({{=<% %>=}}) are not supported by the Rust renderer");
    }
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    for tag in found.iter().filter(|t| t.kind == TagKind::Partial) {
        let reference = &tag.value;
        if stack.contains(reference) {
            return err(format!(
                "partial cycle: {} -> {reference}",
                stack.join(" -> ")
            ));
        }
        refuse_jinja(reference)?;
        let Some(body) = provider.resolve(reference) else {
            return err(format!("unresolved partial: {reference}"));
        };
        stack.push(reference.clone());
        let expanded = pre_expand_partials(&body, provider, stack);
        stack.pop();
        out.push_str(&text[pos..tag.start]);
        out.push_str(&expanded?);
        pos = tag.end;
    }
    out.push_str(&text[pos..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(template: &str, payload: &Value, format: &str) -> Result<String, RenderError> {
        let provider = InMemoryProvider::default();
        render(&RenderRequest::new(Body::Inline(template), payload, &provider).format(format))
    }

    #[test]
    fn escapes_per_format_and_raw_bypasses() {
        let p = json!({"v": "a<b"});
        assert_eq!(
            run("{{v}}|{{{v}}}|{{&v}}", &p, "xml").unwrap(),
            "a&lt;b|a<b|a<b"
        );
        assert_eq!(run("{{v}}", &p, "text").unwrap(), "a<b");
    }

    #[test]
    fn whole_floats_print_as_integers() {
        assert_eq!(
            run("{{a}} {{b}}", &json!({"a": 2.0, "b": 2.5}), "text").unwrap(),
            "2 2.5"
        );
    }

    #[test]
    fn budget_fails_closed() {
        let provider = InMemoryProvider::default();
        let p = json!({});
        let e =
            render(&RenderRequest::new(Body::Inline("abcdef"), &p, &provider).max_chars(Some(3)))
                .unwrap_err();
        assert_eq!(e.0, "render exceeded maxChars budget: 6 > 3");
    }

    #[test]
    fn partial_cycles_and_missing_partials_fail() {
        let provider = InMemoryProvider::new(HashMap::from([
            ("a".to_string(), "{{> b}}".to_string()),
            ("b".to_string(), "{{> a}}".to_string()),
        ]));
        let p = json!({});
        let e = render(&RenderRequest::new(Body::Ref("a"), &p, &provider)).unwrap_err();
        assert!(e.0.starts_with("partial cycle"), "{e}");
        let e = run("{{> nope}}", &p, "text").unwrap_err();
        assert_eq!(e.0, "unresolved partial: nope");
    }

    #[test]
    fn the_missing_variable_check_reads_names_as_the_engine_does() {
        let p = json!({ "ys": ["a", "b"], "s": "hello" });
        assert_eq!(
            run("{{ys.01}}", &p, "text").unwrap_err().0,
            "render verify failed: ERR_VAR_NOT_ON_PAYLOAD (ys.01)"
        );
        assert_eq!(run("{{ys.1}} {{ys.length}}", &p, "text").unwrap(), "b 2");
        assert_eq!(
            run("{{s.length}}", &p, "text").unwrap_err().0,
            "render verify failed: ERR_VAR_NOT_ON_PAYLOAD (s.length)"
        );
        assert_eq!(
            run("{{#ys.length}}{{missing}}{{/ys.length}}", &p, "text")
                .unwrap_err()
                .0,
            "render verify failed: ERR_VAR_NOT_ON_PAYLOAD (missing)"
        );
    }

    #[test]
    fn refuses_what_it_does_not_run() {
        let p = json!({});
        assert!(run("{{=<% %>=}}", &p, "text").is_err());
        assert!(run("x", &p, "yaml").is_err());
        let provider = InMemoryProvider::default();
        assert!(render(&RenderRequest::new(Body::Ref("t.jinja"), &p, &provider)).is_err());
    }
}
