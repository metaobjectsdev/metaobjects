//! The scope-pattern grammar (FR-023 §4.3): does a fully-qualified node name fall inside
//! an `include` / `exclude` scope? Ported from the TypeScript engine
//! (`metadata/src/scope.ts`) and Python's `scope.py`, which compile a pattern to a regular
//! expression; this port matches the same language segment by segment instead.
//!
//! A pattern is segments joined by `::`. `**` spans one or more whole segments; `*` matches
//! any run of characters inside one segment and never crosses a separator. Every other
//! character is literal. No segment of a name a pattern matches contains a `:`.

use crate::errors::{ERR_SCOPE_PATTERN_INVALID, MetaError};
use crate::node::PACKAGE_SEP;

const SPAN: &str = "**";
const WILDCARD: char = '*';

/// One segment of a compiled pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Segment {
    /// `**`: one or more whole segments.
    Span,
    /// A glob inside one segment: literal parts split at each `*`.
    Glob(Vec<String>),
}

/// A compiled pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pattern(Vec<Segment>);

/// A compiled `include` / `exclude` pair.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CompiledScope {
    include: Vec<Pattern>,
    exclude: Vec<Pattern>,
}

fn invalid(message: String) -> MetaError {
    MetaError::code(ERR_SCOPE_PATTERN_INVALID, message)
}

/// Compile one pattern. An empty pattern, an empty segment and a single `:` are
/// `ERR_SCOPE_PATTERN_INVALID`.
pub fn compile_pattern(pattern: &str) -> Result<Pattern, MetaError> {
    if pattern.is_empty() {
        return Err(invalid("scope pattern must not be empty".into()));
    }
    let mut segments = Vec::new();
    for segment in pattern.split(PACKAGE_SEP) {
        if segment.is_empty() {
            return Err(invalid(format!(
                "empty segment in scope pattern \"{pattern}\""
            )));
        }
        if segment.contains(':') {
            return Err(invalid(format!(
                "scope pattern \"{pattern}\" has a malformed separator (an odd run of \":\") — segments are joined by \"::\", never a single \":\""
            )));
        }
        segments.push(if segment == SPAN {
            Segment::Span
        } else {
            Segment::Glob(segment.split(WILDCARD).map(str::to_string).collect())
        });
    }
    Ok(Pattern(segments))
}

/// Compile a scope. An absent or empty `include` means everything; `exclude` is applied
/// after it.
pub fn compile_scope(
    include: Option<&[String]>,
    exclude: Option<&[String]>,
) -> Result<CompiledScope, MetaError> {
    let compile = |ps: Option<&[String]>| -> Result<Vec<Pattern>, MetaError> {
        ps.unwrap_or_default()
            .iter()
            .map(|p| compile_pattern(p))
            .collect()
    };
    Ok(CompiledScope {
        include: compile(include)?,
        exclude: compile(exclude)?,
    })
}

/// Does a glob (literal parts split at each `*`) match the whole of `text`?
fn glob_matches(parts: &[String], text: &str) -> bool {
    let Some((first, rest)) = parts.split_first() else {
        return text.is_empty();
    };
    let Some(mut tail) = text.strip_prefix(first.as_str()) else {
        return false;
    };
    let Some((last, middle)) = rest.split_last() else {
        return tail.is_empty();
    };
    for part in middle {
        match tail.find(part.as_str()) {
            Some(i) => tail = &tail[i + part.len()..],
            None => return false,
        }
    }
    tail.len() >= last.len() && tail.ends_with(last.as_str())
}

fn segments_match(pattern: &[Segment], name: &[&str]) -> bool {
    match pattern.split_first() {
        None => name.is_empty(),
        Some((Segment::Span, rest)) => {
            (1..=name.len()).any(|taken| segments_match(rest, &name[taken..]))
        }
        Some((Segment::Glob(parts), rest)) => name
            .split_first()
            .is_some_and(|(first, tail)| glob_matches(parts, first) && segments_match(rest, tail)),
    }
}

impl Pattern {
    /// Does the pattern match the whole of `fqn`?
    pub fn matches(&self, fqn: &str) -> bool {
        let name: Vec<&str> = fqn.split(PACKAGE_SEP).collect();
        // A segment is non-empty and holds no `:`: an odd run of colons, or an empty
        // segment, is a name no pattern matches.
        if name.iter().any(|s| s.is_empty() || s.contains(':')) {
            return false;
        }
        segments_match(&self.0, &name)
    }
}

/// Is `fqn` inside the scope? An empty `include` means everything.
pub fn matches_scope(fqn: &str, scope: &CompiledScope) -> bool {
    let included = scope.include.is_empty() || scope.include.iter().any(|p| p.matches(fqn));
    included && !scope.exclude.iter().any(|p| p.matches(fqn))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(pattern: &str, fqn: &str) -> bool {
        compile_pattern(pattern).unwrap().matches(fqn)
    }

    #[test]
    fn a_span_covers_one_or_more_segments() {
        assert!(m("acme::**", "acme::Order"));
        assert!(m("acme::**", "acme::sales::Order"));
        assert!(!m("acme::**", "acme"));
        assert!(m("**", "Order"));
        assert!(m("**::Order", "a::b::Order"));
        assert!(!m("**::Order", "Order"));
    }

    #[test]
    fn a_star_stays_inside_its_segment() {
        assert!(m("acme::Or*", "acme::Order"));
        assert!(m("acme::*", "acme::Order"));
        assert!(!m("acme::*", "acme::sales::Order"));
        assert!(m("a*b*c", "abc"));
        assert!(m("a*b*c", "aXbYc"));
        assert!(!m("a*b*c", "aXbY"));
        assert!(m("*der", "Order"));
        assert!(!m("ab*ba", "aba"));
    }

    #[test]
    fn everything_else_is_literal() {
        assert!(m("acme::Order", "acme::Order"));
        assert!(!m("acme::Order", "acme::Orders"));
        assert!(m("a.b", "a.b"));
        assert!(!m("a.b", "aXb"));
    }

    #[test]
    fn a_malformed_pattern_is_refused() {
        for bad in ["", "acme::", "::acme", "acme:Order", "acme:::Order"] {
            let e = compile_pattern(bad).unwrap_err();
            assert_eq!(e.code, ERR_SCOPE_PATTERN_INVALID, "{bad}");
        }
    }

    #[test]
    fn exclude_applies_after_include() {
        let s = compile_scope(
            Some(&["acme::**".to_string()]),
            Some(&["acme::internal::**".to_string()]),
        )
        .unwrap();
        assert!(matches_scope("acme::Order", &s));
        assert!(!matches_scope("acme::internal::Audit", &s));
        assert!(!matches_scope("other::Order", &s));
        assert!(matches_scope("anything", &CompiledScope::default()));
    }
}
