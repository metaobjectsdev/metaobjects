//! The Mustache engine: a template's tags rendered over a JSON payload, by the rules the reference
//! renderer (the TypeScript port, on mustache.js) follows.
//!
//! The crate owns this rather than handing the template to a general Mustache engine, because
//! what a render produces is decided here and has to agree, byte for byte, with every other port:
//!
//! - **Lookup.** A name is tried against each context from the innermost outward, and the first
//!   context on which it resolves wins. A dotted name is tried WHOLE against each context: one that
//!   holds the first segment but not the rest, or whose walk reaches a null, is skipped, not a stop.
//!   A present `null` resolves (it renders empty, and it stops the walk outward).
//! - **Properties.** An object's key, a list's index and a list's `length`, as a JavaScript property
//!   read finds them; a string's `length` and indices too, when they end a dotted name.
//! - **Truthiness.** `false`, `null`, `0`, `NaN` and `""` are falsy; a list renders its body once
//!   per element; any object is truthy. A number keeps its value for printing, so `0` is falsy
//!   for a section and still prints as `0`.
//! - **Whitespace.** A line holding only whitespace and tags that print nothing (sections, closes,
//!   comments), and at least one of them, is removed whole, its newline included.
//! - **Printing.** A number prints in its shortest form, a whole float as an integer; a boolean as
//!   `true` / `false`; `null` as nothing; a list as its elements joined with `,` and an object as
//!   `[object Object]`, as JavaScript writes them. A string is escaped for the format, unless the
//!   tag is raw (`{{{x}}}`, `{{&x}}`); a number is never escaped.
//!
//! Partials are expanded before this runs and set-delimiter tags are refused, so neither reaches it.

use std::borrow::Cow;

use serde_json::Value;

use crate::escapers;
use crate::tags::{Tag, TagKind};

/// The current-context name.
const IMPLICIT_ITERATOR: &str = ".";
/// The list and string property a JavaScript read finds.
const LENGTH: &str = "length";

/// Render the scanned `tags` of `text` over `payload`, escaping each `{{value}}` for `format`.
///
/// # Errors
/// `format` is not a registered render format.
pub(crate) fn render(
    text: &str,
    tags: &[Tag],
    payload: &Value,
    format: &str,
) -> Result<String, String> {
    if !escapers::is_format(format) {
        return Err(format!("unknown render format \"{format}\""));
    }
    let tokens = tokenize(text, tags);
    let mut out = String::with_capacity(text.len());
    let mut stack = vec![Cow::Borrowed(payload)];
    render_tokens(&tokens, &mut stack, format, &mut out);
    Ok(out)
}

/// A piece of the template: literal text (already stripped of standalone lines) or a tag.
enum Token<'t> {
    Text(String),
    Tag(&'t Tag),
}

/// The template as text and tags, with every standalone line removed.
///
/// The rule is the reference engine's: on each line, every whitespace character of the text is
/// removed, the newline included, when the line holds at least one tag and neither a
/// non-whitespace character nor an interpolation.
fn tokenize<'t>(text: &str, tags: &'t [Tag]) -> Vec<Token<'t>> {
    // Byte offsets of the whitespace characters to drop.
    let mut dropped = vec![false; text.len()];
    let mut line = LineState::default();
    let mut pos = 0;
    for tag in tags {
        line.text(&text[pos..tag.start], pos, &mut dropped);
        line.has_tag = true;
        if matches!(tag.kind, TagKind::Name | TagKind::Triple | TagKind::Amp) {
            line.non_space = true;
        }
        pos = tag.end;
    }
    line.text(&text[pos..], pos, &mut dropped);
    line.strip(&mut dropped);

    let kept = |from: usize, to: usize| -> String {
        text[from..to]
            .char_indices()
            .filter(|(i, _)| !dropped[from + i])
            .map(|(_, c)| c)
            .collect()
    };
    let mut tokens = Vec::with_capacity(tags.len() * 2 + 1);
    let mut pos = 0;
    for tag in tags {
        tokens.push(Token::Text(kept(pos, tag.start)));
        tokens.push(Token::Tag(tag));
        pos = tag.end;
    }
    tokens.push(Token::Text(kept(pos, text.len())));
    tokens
}

/// What the standalone rule tracks about the current line.
#[derive(Default)]
struct LineState {
    has_tag: bool,
    non_space: bool,
    /// Byte offsets of the line's whitespace characters.
    spaces: Vec<usize>,
}

impl LineState {
    fn text(&mut self, segment: &str, offset: usize, dropped: &mut [bool]) {
        for (i, c) in segment.char_indices() {
            if is_js_whitespace(c) {
                self.spaces.push(offset + i);
            } else {
                self.non_space = true;
            }
            if c == '\n' {
                self.strip(dropped);
            }
        }
    }

    fn strip(&mut self, dropped: &mut [bool]) {
        if self.has_tag && !self.non_space {
            for &at in &self.spaces {
                dropped[at] = true;
            }
        }
        self.spaces.clear();
        self.has_tag = false;
        self.non_space = false;
    }
}

/// JavaScript's `\s`: Unicode white space except NEL (U+0085), plus the byte-order mark.
fn is_js_whitespace(c: char) -> bool {
    (c.is_whitespace() && c != '\u{0085}') || c == '\u{FEFF}'
}

fn render_tokens<'a>(
    tokens: &[Token<'_>],
    stack: &mut Vec<Cow<'a, Value>>,
    format: &str,
    out: &mut String,
) {
    let mut i = 0;
    while i < tokens.len() {
        match &tokens[i] {
            Token::Text(text) => out.push_str(text),
            Token::Tag(tag) => match tag.kind {
                TagKind::Name => {
                    if let Some(value) = lookup(&tag.value, stack) {
                        print(&value, Some(format), out);
                    }
                }
                TagKind::Triple | TagKind::Amp => {
                    if let Some(value) = lookup(&tag.value, stack) {
                        print(&value, None, out);
                    }
                }
                TagKind::Section | TagKind::Inverted => {
                    let close = matching_close_token(tokens, i);
                    let body = &tokens[i + 1..close];
                    let value = lookup(&tag.value, stack);
                    if tag.kind == TagKind::Inverted {
                        if value.as_deref().is_none_or(is_falsy_or_empty) {
                            render_tokens(body, stack, format, out);
                        }
                    } else if let Some(value) = value.filter(|v| is_truthy(v)) {
                        render_section(value, body, stack, format, out);
                    }
                    i = close;
                }
                TagKind::Close | TagKind::Partial | TagKind::Comment | TagKind::Delimiters => {}
            },
        }
        i += 1;
    }
}

/// A truthy section's body: once per element of a list, once with the value as the context for an
/// object, a string or a number, and once in the current context for `true`.
fn render_section<'a>(
    value: Cow<'a, Value>,
    body: &[Token<'_>],
    stack: &mut Vec<Cow<'a, Value>>,
    format: &str,
    out: &mut String,
) {
    match value {
        Cow::Borrowed(Value::Array(items)) => {
            for item in items {
                stack.push(Cow::Borrowed(item));
                render_tokens(body, stack, format, out);
                stack.pop();
            }
        }
        Cow::Owned(Value::Array(items)) => {
            for item in items {
                stack.push(Cow::Owned(item));
                render_tokens(body, stack, format, out);
                stack.pop();
            }
        }
        Cow::Borrowed(Value::Bool(_)) | Cow::Owned(Value::Bool(_)) => {
            render_tokens(body, stack, format, out);
        }
        other => {
            stack.push(other);
            render_tokens(body, stack, format, out);
            stack.pop();
        }
    }
}

/// The token index of the close that ends the section opened at `open`.
fn matching_close_token(tokens: &[Token<'_>], open: usize) -> usize {
    let mut depth = 0usize;
    for (offset, token) in tokens[open + 1..].iter().enumerate() {
        let Token::Tag(tag) = token else { continue };
        match tag.kind {
            TagKind::Section | TagKind::Inverted => depth += 1,
            TagKind::Close if depth == 0 => return open + 1 + offset,
            TagKind::Close => depth -= 1,
            _ => {}
        }
    }
    tokens.len()
}

/// `name` resolved against the context stack, innermost first. `None` means absent.
pub(crate) fn lookup<'a>(name: &str, stack: &[Cow<'a, Value>]) -> Option<Cow<'a, Value>> {
    if name == IMPLICIT_ITERATOR {
        return stack.last().cloned();
    }
    let dotted = name.find('.').is_some_and(|at| at > 0);
    stack.iter().rev().find_map(|context| {
        if dotted {
            resolve_path(context, name)
        } else {
            // An undotted name is looked up only on an object or a list, as JavaScript's `in`.
            match context.as_ref() {
                Value::Object(_) | Value::Array(_) => property(context, name),
                _ => None,
            }
        }
    })
}

/// A dotted name walked from `context`: it resolves when its last segment is a property of the
/// value the leading segments reach.
fn resolve_path<'a>(context: &Cow<'a, Value>, name: &str) -> Option<Cow<'a, Value>> {
    let mut value = context.clone();
    for segment in name.split('.') {
        value = property(&value, segment)?;
    }
    Some(value)
}

/// One property of a JSON value, as a JavaScript property read finds it.
fn property<'a>(value: &Cow<'a, Value>, key: &str) -> Option<Cow<'a, Value>> {
    match value {
        Cow::Borrowed(v) => borrowed_property(v, key),
        Cow::Owned(v) => borrowed_property(v, key).map(|p| Cow::Owned(p.into_owned())),
    }
}

fn borrowed_property<'a>(value: &'a Value, key: &str) -> Option<Cow<'a, Value>> {
    match value {
        Value::Object(map) => map.get(key).map(Cow::Borrowed),
        Value::Array(items) if key == LENGTH => Some(Cow::Owned(Value::from(items.len()))),
        Value::Array(items) => array_index(key)
            .and_then(|i| items.get(i))
            .map(Cow::Borrowed),
        Value::String(s) if key == LENGTH => {
            Some(Cow::Owned(Value::from(s.encode_utf16().count())))
        }
        Value::String(s) => array_index(key)
            .and_then(|i| {
                let unit = *s.encode_utf16().collect::<Vec<u16>>().get(i)?;
                Some(String::from_utf16_lossy(&[unit]))
            })
            .map(|c| Cow::Owned(Value::String(c))),
        _ => None,
    }
}

/// `key` as a JavaScript array index: a canonical non-negative integer.
fn array_index(key: &str) -> Option<usize> {
    let i = key.parse::<usize>().ok()?;
    (i.to_string() == key).then_some(i)
}

/// JavaScript truthiness: `false`, `null`, `0`, `NaN` and `""` are falsy, everything else truthy.
pub(crate) fn is_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// What an inverted section renders for: a falsy value or an empty list.
pub(crate) fn is_falsy_or_empty(value: &Value) -> bool {
    !is_truthy(value) || value.as_array().is_some_and(Vec::is_empty)
}

/// Write `value` as the reference engine prints it; `escape_for` is the format of an escaped tag.
fn print(value: &Value, escape_for: Option<&str>, out: &mut String) {
    match value {
        Value::Null => {}
        // A number is never escaped, as the reference engine writes it.
        Value::Number(n) => out.push_str(&number_text(n)),
        other => {
            let text = js_string(other);
            match escape_for.and_then(|format| escapers::escape(format, &text)) {
                Some(escaped) => out.push_str(&escaped),
                None => out.push_str(&text),
            }
        }
    }
}

/// `String(value)` as JavaScript writes it.
fn js_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => number_text(n),
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

/// A number in its shortest text, with a whole float written as an integer (`2.0` -> `2`), as
/// the other ports write them.
pub(crate) fn number_text(n: &serde_json::Number) -> String {
    if n.is_i64() || n.is_u64() {
        return n.to_string();
    }
    match n.as_f64() {
        Some(f) if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e21 => format!("{f:.0}"),
        Some(f) => f.to_string(),
        None => n.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use crate::escapers::FORMAT_TEXT;
    use crate::tags::scan;

    fn run(template: &str, payload: &Value) -> String {
        super::render(
            template,
            &scan(template).expect("scan"),
            payload,
            FORMAT_TEXT,
        )
        .expect("render")
    }

    #[test]
    fn a_dotted_name_is_tried_whole_against_each_context() {
        let p = json!({ "a": { "b": 1 }, "items": [{ "a": { "c": 2 } }, { "a": { "b": 8 } }, { "a": null }] });
        assert_eq!(run("{{#items}}[{{a.b}}]{{/items}}", &p), "[1][8][1]");
    }

    #[test]
    fn a_present_null_stops_the_walk_outward() {
        let p = json!({ "v": 1, "a": { "b": 1 }, "items": [{ "v": null, "a": { "b": null } }] });
        assert_eq!(run("{{#items}}[{{v}}|{{a.b}}]{{/items}}", &p), "[|]");
    }

    #[test]
    fn length_and_index_read_as_javascript_properties() {
        let p = json!({ "xs": [[1, 2], []], "s": "héllo", "ys": ["a", "b"] });
        assert_eq!(run("{{#xs}}{{length}};{{/xs}}", &p), "2;0;");
        assert_eq!(run("{{s.length}} {{s.1}} {{ys.1}} {{ys.01}}", &p), "5 é b ");
    }

    #[test]
    fn zero_and_nan_free_numbers_follow_javascript_truthiness() {
        let p = json!({ "z": 0, "f": 0.0, "n": 2.5, "e": "" });
        assert_eq!(
            run(
                "{{#z}}y{{/z}}{{^z}}n{{/z}}{{#f}}y{{/f}}{{^f}}n{{/f}}{{#n}}[{{.}}]{{/n}}{{^e}}empty{{/e}}",
                &p
            ),
            "nn[2.5]empty"
        );
    }

    #[test]
    fn lists_and_objects_print_as_javascript_writes_them() {
        let p = json!({ "xs": [1, null, "a", [2, 3]], "o": {}, "t": true });
        assert_eq!(
            run("{{xs}}|{{o}}|{{t}}", &p),
            "1,,a,2,3|[object Object]|true"
        );
    }

    #[test]
    fn standalone_lines_are_removed_whole() {
        let p = json!({ "items": [1, 2] });
        assert_eq!(
            run(
                "start\n  {{#items}}\n- {{.}}\n  {{/items}}  \n{{! note }}\nend",
                &p
            ),
            "start\n- 1\n- 2\nend"
        );
        // A line that also interpolates keeps its whitespace.
        assert_eq!(run("  {{#items}}{{.}}{{/items}}\n", &p), "  12\n");
        // NEL is not white space to JavaScript's `\s`, so its line is not standalone.
        assert_eq!(
            run("a\n{{#items}}\u{0085}\n{{/items}}b", &p),
            "a\n\u{0085}\n\u{0085}\nb"
        );
    }
}
