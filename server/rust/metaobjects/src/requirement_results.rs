//! Strict JUnit XML test-results reader for `cargo meta verify --requirement-results`.
//!
//! Reads one or more JUnit XML files (root `<testsuites>` or `<testsuite>`) and produces a map
//! from exact `<testcase name="...">` string to [`TestOutcome`]. Missing files, unreadable files,
//! malformed XML, DTD declarations and non-JUnit root elements return [`RequirementResultsError`]
//! naming the offending file.

use std::collections::BTreeMap;
use std::fmt;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TestOutcome {
    Passed,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequirementResultsError {
    pub file: String,
    pub detail: String,
}

impl RequirementResultsError {
    pub fn new(file: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            file: file.into(),
            detail: detail.into(),
        }
    }
}

impl fmt::Display for RequirementResultsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "requirement results file '{}' {}",
            self.file, self.detail
        )
    }
}

impl std::error::Error for RequirementResultsError {}

/// Combine two outcomes for the same test name: `Failed` beats `Passed` beats `Skipped`.
pub fn merge_test_outcome(existing: Option<TestOutcome>, incoming: TestOutcome) -> TestOutcome {
    match (existing, incoming) {
        (None, inc) => inc,
        (Some(TestOutcome::Failed), _) | (_, TestOutcome::Failed) => TestOutcome::Failed,
        (Some(TestOutcome::Passed), _) | (_, TestOutcome::Passed) => TestOutcome::Passed,
        (Some(TestOutcome::Skipped), TestOutcome::Skipped) => TestOutcome::Skipped,
    }
}

fn decode_xml_entities(raw: &str, file: &str) -> Result<String, RequirementResultsError> {
    if !raw.contains('&') {
        return Ok(raw.to_string());
    }
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'&' {
            let ch = raw[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }
        let Some(rel_semi) = raw[i + 1..].find(';') else {
            return Err(RequirementResultsError::new(
                file,
                "is not valid JUnit XML: unterminated XML entity",
            ));
        };
        let entity = &raw[i + 1..i + 1 + rel_semi];
        match entity {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                let cp = u32::from_str_radix(&entity[2..], 16).map_err(|_| {
                    RequirementResultsError::new(
                        file,
                        format!("is not valid JUnit XML: invalid numeric entity '&{entity};'"),
                    )
                })?;
                let ch = char::from_u32(cp).ok_or_else(|| {
                    RequirementResultsError::new(
                        file,
                        format!("is not valid JUnit XML: invalid codepoint '&{entity};'"),
                    )
                })?;
                out.push(ch);
            }
            _ if entity.starts_with('#') => {
                let cp = entity[1..].parse::<u32>().map_err(|_| {
                    RequirementResultsError::new(
                        file,
                        format!("is not valid JUnit XML: invalid numeric entity '&{entity};'"),
                    )
                })?;
                let ch = char::from_u32(cp).ok_or_else(|| {
                    RequirementResultsError::new(
                        file,
                        format!("is not valid JUnit XML: invalid codepoint '&{entity};'"),
                    )
                })?;
                out.push(ch);
            }
            _ => {
                return Err(RequirementResultsError::new(
                    file,
                    format!("is not valid JUnit XML: unknown XML entity '&{entity};'"),
                ));
            }
        }
        i += 2 + rel_semi;
    }
    Ok(out)
}

fn local_name(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, local)| local)
}

struct ActiveCase {
    depth: usize,
    name: Option<String>,
    failed: bool,
    skipped: bool,
}

/// Parse one JUnit XML document into `testcase_name -> TestOutcome`.
pub fn parse_junit_xml(
    xml: &str,
    file: &str,
) -> Result<BTreeMap<String, TestOutcome>, RequirementResultsError> {
    let fail =
        |msg: String| RequirementResultsError::new(file, format!("is not valid JUnit XML: {msg}"));
    let text = xml.strip_prefix('\u{feff}').unwrap_or(xml);
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    let mut stack: Vec<String> = Vec::new();
    let mut root_name: Option<String> = None;
    let mut root_closed = false;
    let mut active_case: Option<ActiveCase> = None;
    let mut results: BTreeMap<String, TestOutcome> = BTreeMap::new();

    let finish_case = |results: &mut BTreeMap<String, TestOutcome>,
                       name: Option<String>,
                       failed: bool,
                       skipped: bool| {
        if let Some(n) = name
            && !n.is_empty()
        {
            let outcome = if failed {
                TestOutcome::Failed
            } else if skipped {
                TestOutcome::Skipped
            } else {
                TestOutcome::Passed
            };
            let merged = merge_test_outcome(results.get(&n).copied(), outcome);
            results.insert(n, merged);
        }
    };

    while i < len {
        // Text node outside tags.
        if bytes[i] != b'<' {
            let start = i;
            while i < len && bytes[i] != b'<' {
                i += 1;
            }
            if stack.is_empty() && !text[start..i].trim().is_empty() {
                return Err(fail("unexpected text outside root element".into()));
            }
            continue;
        }

        // XML comment <!-- ... -->
        if text[i..].starts_with("<!--") {
            let Some(end) = text[i + 4..].find("-->") else {
                return Err(fail("unterminated comment".into()));
            };
            i = i + 4 + end + 3;
            continue;
        }

        // Processing instruction <? ... ?>
        if text[i..].starts_with("<?") {
            let Some(end) = text[i + 2..].find("?>") else {
                return Err(fail("unterminated processing instruction".into()));
            };
            i = i + 2 + end + 2;
            continue;
        }

        // CDATA <![CDATA[ ... ]]>
        if text[i..].starts_with("<![CDATA[") {
            if stack.is_empty() {
                return Err(fail("CDATA outside root element".into()));
            }
            let Some(end) = text[i + 9..].find("]]>") else {
                return Err(fail("unterminated CDATA section".into()));
            };
            i = i + 9 + end + 3;
            continue;
        }

        // DTD / ENTITY declaration
        if text[i..].starts_with("<!") {
            return Err(fail(
                "DTD or declaration is not permitted in JUnit XML".into(),
            ));
        }

        // Closing tag </name>
        if text[i..].starts_with("</") {
            i += 2;
            let name_start = i;
            while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                i += 1;
            }
            let close_name = local_name(&text[name_start..i]);
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len || bytes[i] != b'>' {
                return Err(fail(format!("malformed closing tag '</{close_name}'")));
            }
            i += 1;
            let Some(top) = stack.pop() else {
                return Err(fail(format!("unexpected closing tag '</{close_name}>'")));
            };
            if top != close_name {
                return Err(fail(format!(
                    "mismatched closing tag '</{close_name}>' (expected '</{top}>')"
                )));
            }
            if let Some(ac) = &active_case
                && stack.len() == ac.depth
                && close_name == "testcase"
            {
                let ac = active_case.take().unwrap();
                finish_case(&mut results, ac.name, ac.failed, ac.skipped);
            }
            if stack.is_empty() {
                root_closed = true;
            }
            continue;
        }

        // Opening or self-closing tag.
        if root_closed {
            return Err(fail("unexpected content after root element".into()));
        }
        i += 1; // skip '<'
        let name_start = i;
        while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' && bytes[i] != b'/' {
            i += 1;
        }
        if i == name_start {
            return Err(fail("empty tag name".into()));
        }
        let tag_name = local_name(&text[name_start..i]).to_string();

        if root_name.is_none() {
            if tag_name != "testsuites" && tag_name != "testsuite" {
                return Err(fail(format!(
                    "root element must be <testsuites> or <testsuite>, got <{tag_name}>"
                )));
            }
            root_name = Some(tag_name.clone());
        }

        let mut name_attr: Option<String> = None;
        let mut self_closing = false;

        loop {
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len {
                return Err(fail(format!("unterminated tag '<{tag_name}'")));
            }
            if text[i..].starts_with("/>") {
                self_closing = true;
                i += 2;
                break;
            }
            if bytes[i] == b'>' {
                i += 1;
                break;
            }
            let attr_start = i;
            while i < len
                && !bytes[i].is_ascii_whitespace()
                && bytes[i] != b'='
                && bytes[i] != b'>'
                && bytes[i] != b'/'
            {
                i += 1;
            }
            let attr_name = &text[attr_start..i];
            if attr_name.is_empty() {
                return Err(fail(format!("malformed attribute in '<{tag_name}>'")));
            }
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len || bytes[i] != b'=' {
                return Err(fail(format!(
                    "expected '=' after attribute '{attr_name}' in '<{tag_name}>'"
                )));
            }
            i += 1;
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len || (bytes[i] != b'"' && bytes[i] != b'\'') {
                return Err(fail(format!(
                    "expected quoted value for attribute '{attr_name}' in '<{tag_name}>'"
                )));
            }
            let quote = bytes[i];
            i += 1;
            let val_start = i;
            while i < len && bytes[i] != quote {
                i += 1;
            }
            if i >= len {
                return Err(fail(format!(
                    "unterminated value for attribute '{attr_name}' in '<{tag_name}>'"
                )));
            }
            let raw_val = &text[val_start..i];
            i += 1;
            if tag_name == "testcase" && attr_name == "name" {
                name_attr = Some(decode_xml_entities(raw_val, file)?);
            }
        }

        if let Some(ac) = &mut active_case
            && stack.len() == ac.depth + 1
        {
            if tag_name == "failure" || tag_name == "error" {
                ac.failed = true;
            } else if tag_name == "skipped" {
                ac.skipped = true;
            }
        }

        if self_closing {
            if tag_name == "testcase" && active_case.is_none() {
                finish_case(&mut results, name_attr, false, false);
            }
            if stack.is_empty() {
                root_closed = true;
            }
        } else {
            if tag_name == "testcase" && active_case.is_none() {
                active_case = Some(ActiveCase {
                    depth: stack.len(),
                    name: name_attr,
                    failed: false,
                    skipped: false,
                });
            }
            stack.push(tag_name);
        }
    }

    if root_name.is_none() {
        return Err(fail("document is empty".into()));
    }
    if let Some(unclosed) = stack.last() {
        return Err(fail(format!("unclosed tag '<{unclosed}>'")));
    }
    Ok(results)
}

/// Read and merge one or more JUnit XML files.
pub fn read_junit_results<P: AsRef<Path>>(
    files: &[P],
    cwd: Option<&Path>,
) -> Result<BTreeMap<String, TestOutcome>, RequirementResultsError> {
    let mut merged = BTreeMap::new();
    for file_ref in files {
        let file_path = file_ref.as_ref();
        let display = file_path.to_string_lossy().into_owned();
        let resolved = match cwd {
            Some(base) if !file_path.is_absolute() => base.join(file_path),
            _ => file_path.to_path_buf(),
        };
        let xml = std::fs::read_to_string(&resolved).map_err(|err| {
            let detail = if err.kind() == std::io::ErrorKind::NotFound {
                "does not exist".to_string()
            } else {
                format!("could not be read ({err})")
            };
            RequirementResultsError::new(&display, detail)
        })?;
        for (name, outcome) in parse_junit_xml(&xml, &display)? {
            let next = merge_test_outcome(merged.get(&name).copied(), outcome);
            merged.insert(name, next);
        }
    }
    Ok(merged)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pass_fail_error_skipped_and_merges() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="shop">
    <testcase name="acme::shop::A [object.entity]"/>
    <testcase name="acme::shop::B [object.entity]"><failure message="bad">boom</failure></testcase>
    <testcase name="acme::shop::C [object.entity]"><error type="E">err</error></testcase>
    <testcase name="acme::shop::D [*]"><skipped/></testcase>
    <testcase name="acme::shop::A [object.entity]"><skipped/></testcase>
    <testcase name="acme::shop::E &amp; &quot;F&quot;"/>
  </testsuite>
</testsuites>"#;
        let map = parse_junit_xml(xml, "results.xml").unwrap();
        assert_eq!(
            map.get("acme::shop::A [object.entity]"),
            Some(&TestOutcome::Passed)
        );
        assert_eq!(
            map.get("acme::shop::B [object.entity]"),
            Some(&TestOutcome::Failed)
        );
        assert_eq!(
            map.get("acme::shop::C [object.entity]"),
            Some(&TestOutcome::Failed)
        );
        assert_eq!(map.get("acme::shop::D [*]"), Some(&TestOutcome::Skipped));
        assert_eq!(map.get("acme::shop::E & \"F\""), Some(&TestOutcome::Passed));
    }

    #[test]
    fn refuses_non_junit_and_dtd_naming_file() {
        let err = parse_junit_xml("<report><item/></report>", "bad.xml").unwrap_err();
        assert!(err.to_string().contains("bad.xml"));
        assert!(err.to_string().contains("<report>"));

        let dtd = parse_junit_xml("<!DOCTYPE foo><testsuite/>", "dtd.xml").unwrap_err();
        assert!(dtd.to_string().contains("dtd.xml"));
    }
}
