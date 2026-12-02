//! A template variable missing from the payload fails the render (`ERR_VAR_NOT_ON_PAYLOAD`).
//!
//! The engine renders an absent name as empty text, so a typo (`{{nmae}}`) or a payload
//! field that was renamed would ship a prompt with a silent hole in it. Every port refuses
//! that instead, with one message. This walk runs ahead of the engine, over the template
//! with its partials already expanded, and follows the same rules as the reference (the
//! TypeScript renderer's check on mustache.js's context lookup):
//!
//! - Only interpolations are checked (`{{x}}`, `{{{x}}}`, `{{&x}}`). A section or inverted
//!   section over an absent name is legal and is simply falsy.
//! - A name resolves against the context stack from the innermost context outwards. A
//!   dotted name is tried whole against each context in turn, and is present when its last
//!   segment exists on the value its leading segments reach. A list's `length` is present,
//!   as it is to a JavaScript property read.
//! - A `null` value is present (it renders empty). `.` is always present.
//! - Only what would render is checked: the body of a falsy section and of a truthy
//!   inverted section is skipped, and a list section checks its body once per element.

use std::borrow::Cow;

use serde_json::Value;

use crate::mustache;
use crate::tags::{Tag, TagKind};

/// The error code every port raises for a variable that is not on the payload.
pub const ERR_VAR_NOT_ON_PAYLOAD: &str = "ERR_VAR_NOT_ON_PAYLOAD";

/// The first interpolated name in `tags` that the payload does not carry, if any.
#[must_use]
pub fn first_missing(tags: &[Tag], payload: &Value) -> Option<String> {
    let mut stack = vec![Cow::Borrowed(payload)];
    walk(tags, &mut stack)
}

/// Names resolve through the engine's own lookup and truthiness, so this check and the render
/// cannot disagree on what is present or on which bodies render.
fn walk<'a>(tags: &[Tag], stack: &mut Vec<Cow<'a, Value>>) -> Option<String> {
    let mut i = 0;
    while i < tags.len() {
        let tag = &tags[i];
        match tag.kind {
            TagKind::Name | TagKind::Triple | TagKind::Amp => {
                if mustache::lookup(&tag.value, stack).is_none() {
                    return Some(tag.value.clone());
                }
            }
            TagKind::Section | TagKind::Inverted => {
                let close = matching_close(tags, i);
                let body = &tags[i + 1..close];
                let value = mustache::lookup(&tag.value, stack);
                let missing = if tag.kind == TagKind::Inverted {
                    if value.as_deref().is_none_or(mustache::is_falsy_or_empty) {
                        walk(body, stack)
                    } else {
                        None
                    }
                } else {
                    match value.filter(|v| mustache::is_truthy(v)) {
                        Some(value) => walk_section(value, body, stack),
                        None => None,
                    }
                };
                if missing.is_some() {
                    return missing;
                }
                i = close;
            }
            TagKind::Close | TagKind::Partial | TagKind::Comment | TagKind::Delimiters => {}
        }
        i += 1;
    }
    None
}

/// A truthy section's body, with the contexts the engine renders it in.
fn walk_section<'a>(
    value: Cow<'a, Value>,
    body: &[Tag],
    stack: &mut Vec<Cow<'a, Value>>,
) -> Option<String> {
    let contexts: Vec<Cow<'a, Value>> = match value {
        Cow::Borrowed(Value::Array(items)) => items.iter().map(Cow::Borrowed).collect(),
        Cow::Owned(Value::Array(items)) => items.into_iter().map(Cow::Owned).collect(),
        Cow::Borrowed(Value::Bool(_)) | Cow::Owned(Value::Bool(_)) => return walk(body, stack),
        other => vec![other],
    };
    for context in contexts {
        stack.push(context);
        let missing = walk(body, stack);
        stack.pop();
        if missing.is_some() {
            return missing;
        }
    }
    None
}

/// The index of the close tag that ends the section opened at `open`. The scanner has
/// already refused unbalanced sections, so a close always exists; the end of the list is
/// the fallback.
pub(crate) fn matching_close(tags: &[Tag], open: usize) -> usize {
    let mut depth = 0usize;
    for (offset, tag) in tags[open + 1..].iter().enumerate() {
        match tag.kind {
            TagKind::Section | TagKind::Inverted => depth += 1,
            TagKind::Close if depth == 0 => return open + 1 + offset,
            TagKind::Close => depth -= 1,
            _ => {}
        }
    }
    tags.len()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::first_missing;
    use crate::tags::scan;

    fn missing(template: &str, payload: &serde_json::Value) -> Option<String> {
        first_missing(&scan(template).expect("scan"), payload)
    }

    #[test]
    fn absent_names_are_reported_and_present_ones_are_not() {
        let payload =
            json!({ "name": "Ada", "note": null, "user": { "profile": { "name": "Ada" } } });
        assert_eq!(missing("Hi {{nmae}}", &payload), Some("nmae".to_string()));
        assert_eq!(missing("{{{name}}} {{&note}} {{.}}", &payload), None);
        assert_eq!(missing("{{user.profile.name}}", &payload), None);
        assert_eq!(
            missing("{{user.profile.email}}", &payload),
            Some("user.profile.email".to_string())
        );
    }

    #[test]
    fn sections_over_absent_names_are_legal_and_skip_their_body() {
        let payload = json!({ "flag": false, "items": [] });
        assert_eq!(missing("{{#nope}}{{gone}}{{/nope}}", &payload), None);
        assert_eq!(missing("{{#flag}}{{gone}}{{/flag}}", &payload), None);
        assert_eq!(missing("{{#items}}{{gone}}{{/items}}", &payload), None);
        assert_eq!(missing("{{items.length}}", &payload), None);
        assert_eq!(
            missing("{{#items.length}}{{gone}}{{/items.length}}", &payload),
            None
        );
        assert_eq!(
            missing("{{^nope}}{{gone}}{{/nope}}", &payload),
            Some("gone".to_string())
        );
    }

    #[test]
    fn list_elements_and_outer_contexts_both_resolve() {
        let payload = json!({ "title": "T", "items": [{ "name": "a" }, { "other": 1 }] });
        assert_eq!(missing("{{#items}}{{title}}{{/items}}", &payload), None);
        assert_eq!(
            missing("{{#items}}{{name}}{{/items}}", &payload),
            Some("name".to_string())
        );
    }
}
