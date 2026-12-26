//! `@textSortCase` metadata helpers and conditional emitted-crate transforms for Rust codegen.
//!
//! Projects that do not declare `@textSortCase` on any `layout.dataGrid` receive byte-for-byte
//! identical output across `meta_store`, `meta_service`, `meta_http` and every `<pkg>_http` crate.

use metaobjects::node::{NodeId, Tree};

use crate::emitted::{HTTP_RS, LIST_QUERY_RS, SERVICE_RS, STORE_RS};
use crate::plan::{FieldPlan, Kind};
use crate::writer::CodeWriter;

const ATTR_TEXT_SORT_CASE: &str = "textSortCase";
const ATTR_DB_COLUMN_TYPE: &str = "dbColumnType";
const ATTR_INT_VALUE_MAP: &str = "intValueMap";
const TYPE_LAYOUT: &str = "layout";
const SUBTYPE_DATA_GRID: &str = "dataGrid";

/// Distinct `@textSortCase` modes declared on `layout.dataGrid` children of `obj`,
/// in canonical order (`["insensitive", "sensitive"]`).
pub fn declared_entity_text_sort_cases(tree: &Tree, obj: NodeId) -> Vec<&'static str> {
    let mut insensitive = false;
    let mut sensitive = false;
    for &c in tree.children(obj).iter() {
        let n = tree.node(c);
        if n.type_name != TYPE_LAYOUT || n.sub_type != SUBTYPE_DATA_GRID {
            continue;
        }
        if let Some(mode) = tree.attr(c, ATTR_TEXT_SORT_CASE).and_then(|v| v.as_str()) {
            match mode {
                "insensitive" => insensitive = true,
                "sensitive" => sensitive = true,
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    if insensitive {
        out.push("insensitive");
    }
    if sensitive {
        out.push("sensitive");
    }
    out
}

/// True iff any `layout.dataGrid` node in `tree` under `root` declares `@textSortCase`.
pub fn model_has_text_sort_case(tree: &Tree, root: NodeId) -> bool {
    fn walk(tree: &Tree, id: NodeId) -> bool {
        let n = tree.node(id);
        if n.type_name == TYPE_LAYOUT
            && n.sub_type == SUBTYPE_DATA_GRID
            && tree.attr(id, ATTR_TEXT_SORT_CASE).is_some()
        {
            return true;
        }
        tree.children(id).iter().any(|&c| walk(tree, c))
    }
    walk(tree, root)
}

/// True iff `f` is a scalar text column eligible for `@textSortCase` sorting.
pub fn is_text_sort_field(tree: &Tree, f: &FieldPlan) -> bool {
    if f.array {
        return false;
    }
    match f.kind {
        Kind::String => {
            let db_ty = tree
                .attr(f.node, ATTR_DB_COLUMN_TYPE)
                .and_then(|v| v.as_str());
            !matches!(db_ty, Some("uuid" | "jsonb"))
        }
        Kind::Uri => true,
        Kind::Enum => tree.attr(f.node, ATTR_INT_VALUE_MAP).is_none(),
        _ => false,
    }
}

/// Render a fixed snippet through [`CodeWriter::text`] without a trailing line break.
fn finish_snippet(w: CodeWriter) -> String {
    let mut out = w.finish().expect("balanced");
    if out.ends_with('\n') {
        out.pop();
    }
    out
}

/// Text of `meta_http/src/list_query.rs`. When `with_text_sort_case` is false, strips the
/// text-sort-case additions so models without `@textSortCase` stay byte-identical.
pub fn list_query_rs(with_text_sort_case: bool) -> String {
    if with_text_sort_case {
        return LIST_QUERY_RS.to_string();
    }
    let mut w1 = CodeWriter::new();
    w1.text(
        r#"pub struct SortRule {
    pub field: &'static str,
    pub descending: bool,
}"#,
    );
    let r1 = finish_snippet(w1);
    let s = LIST_QUERY_RS.replacen(
        "pub struct SortRule {\n    pub field: &'static str,\n    pub descending: bool,\n    pub text_sort_cases: &'static [&'static str],\n}",
        &r1,
        1,
    );
    assert_ne!(s, LIST_QUERY_RS, "SortRule anchor not found");

    let mut w2 = CodeWriter::new();
    w2.text(
        r#"pub struct Sort {
    pub field: String,
    pub descending: bool,
}"#,
    );
    let r2 = finish_snippet(w2);
    let s2 = s.replacen(
        "pub struct Sort {\n    pub field: String,\n    pub descending: bool,\n    pub text_case: Option<String>,\n}",
        &r2,
        1,
    );
    assert_ne!(s2, s, "Sort anchor not found");

    let mut w3 = CodeWriter::new();
    w3.text(
        r#"fn sort(spec_text: &str, spec: &ListSpec) -> Result<Sort, Refusal> {
    let (field, order) = match spec_text.split_once(':') {
        Some((field, order)) => (field, Some(order)),
        None => (spec_text, None),
    };
    let refuse = || {
        Refusal::new(
            "invalid_sort",
            vec![
                ("field", Value::from(field)),
                ("expected", Value::from(SORT_EXPECTED)),
                ("allowed", names(spec.sorts.iter().map(|r| r.field))),
            ],
        )
    };
    let rule = spec.sorts.iter().find(|r| r.field == field).ok_or_else(refuse)?;
    let descending = match order.map(str::to_ascii_lowercase).as_deref() {
        None => rule.descending,
        Some("asc") => false,
        Some("desc") => true,
        Some(_) => return Err(refuse()),
    };
    Ok(Sort { field: field.to_string(), descending })
}"#,
    );
    let r3 = finish_snippet(w3);
    let s3 = s2.replacen(
        r#"fn sort(spec_text: &str, spec: &ListSpec) -> Result<Sort, Refusal> {
    let segs: Vec<&str> = spec_text.split(':').collect();
    let field = segs[0];
    let refuse = || {
        Refusal::new(
            "invalid_sort",
            vec![
                ("field", Value::from(field)),
                ("expected", Value::from(SORT_EXPECTED)),
                ("allowed", names(spec.sorts.iter().map(|r| r.field))),
            ],
        )
    };
    let rule = spec.sorts.iter().find(|r| r.field == field).ok_or_else(refuse)?;
    if segs.len() > 3 {
        return Err(refuse());
    }
    let order = segs.get(1).copied();
    let descending = match order.map(str::to_ascii_lowercase).as_deref() {
        None => rule.descending,
        Some("asc") => false,
        Some("desc") => true,
        Some(_) => return Err(refuse()),
    };
    let text_case = match segs.get(2).copied() {
        None => None,
        Some(mode @ ("insensitive" | "sensitive")) if rule.text_sort_cases.contains(&mode) => {
            Some(mode.to_string())
        }
        Some(_) => return Err(refuse()),
    };
    Ok(Sort { field: field.to_string(), descending, text_case })
}"#,
        &r3,
        1,
    );
    assert_ne!(s3, s2, "sort() anchor not found");
    s3
}

/// Text of `meta_http/src/lib.rs`.
pub fn http_rs(with_text_sort_case: bool) -> String {
    if !with_text_sort_case {
        return HTTP_RS.to_string();
    }
    let mut w = CodeWriter::new();
    w.text(
        r#".map(|s| meta_store::Sort {
            field: s.field,
            descending: s.descending,
            text_case: s.text_case,
        })"#,
    );
    let r = finish_snippet(w);
    let out = HTTP_RS.replacen(
        ".map(|s| meta_store::Sort { field: s.field, descending: s.descending })",
        &r,
        1,
    );
    assert_ne!(out, HTTP_RS, "http.rs Sort anchor not found");
    out
}

/// Text of `meta_service/src/lib.rs`.
pub fn service_rs(with_text_sort_case: bool) -> String {
    if !with_text_sort_case {
        return SERVICE_RS.to_string();
    }
    let mut w1 = CodeWriter::new();
    w1.text(
        r#"    let sig: Vec<Value> = keys
        .iter()
        .map(|s| {
            let mut items = vec![
                Value::from(s.field.as_str()),
                Value::from(if s.descending { "desc" } else { "asc" }),
            ];
            if let Some(tc) = &s.text_case {
                items.push(Value::from(tc.as_str()));
            }
            Value::Array(items)
        })
        .collect();"#,
    );
    let r1 = finish_snippet(w1);
    let s1 = SERVICE_RS.replacen(
        r#"    let sig: Vec<Value> = keys
        .iter()
        .map(|s| {
            Value::Array(vec![
                Value::from(s.field.as_str()),
                Value::from(if s.descending { "desc" } else { "asc" }),
            ])
        })
        .collect();"#,
        &r1,
        1,
    );
    assert_ne!(s1, SERVICE_RS, "service.rs sig anchor not found");

    let mut w2 = CodeWriter::new();
    w2.text(
        r#"    let expected_sig: Vec<Value> = keys
        .iter()
        .map(|s| {
            let mut items = vec![
                Value::from(s.field.as_str()),
                Value::from(if s.descending { "desc" } else { "asc" }),
            ];
            if let Some(tc) = &s.text_case {
                items.push(Value::from(tc.as_str()));
            }
            Value::Array(items)
        })
        .collect();"#,
    );
    let r2 = finish_snippet(w2);
    let s2 = s1.replacen(
        r#"    let expected_sig: Vec<Value> = keys
        .iter()
        .map(|s| {
            Value::Array(vec![
                Value::from(s.field.as_str()),
                Value::from(if s.descending { "desc" } else { "asc" }),
            ])
        })
        .collect();"#,
        &r2,
        1,
    );
    assert_ne!(s2, s1, "service.rs expected_sig anchor not found");
    s2
}

/// Text of `meta_store/src/lib.rs`.
pub fn store_rs(with_text_sort_case: bool) -> String {
    if !with_text_sort_case {
        return STORE_RS.to_string();
    }
    let mut w1 = CodeWriter::new();
    w1.text(
        r#"#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sort {
    pub field: String,
    pub descending: bool,
    pub text_case: Option<String>,
}"#,
    );
    let r1 = finish_snippet(w1);
    let s1 = STORE_RS.replacen(
        r#"#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sort {
    pub field: String,
    pub descending: bool,
}"#,
        &r1,
        1,
    );
    assert_ne!(s1, STORE_RS, "store.rs Sort anchor not found");

    let mut w2 = CodeWriter::new();
    w2.text(
        r#"        if !keys.iter().any(|s| s.field == *field) {
            keys.push(Sort { field: field.to_string(), descending: false, text_case: None });
        }"#,
    );
    let r2 = finish_snippet(w2);
    let s2 = s1.replacen(
        r#"        if !keys.iter().any(|s| s.field == *field) {
            keys.push(Sort { field: field.to_string(), descending: false });
        }"#,
        &r2,
        1,
    );
    assert_ne!(s2, s1, "store.rs effective_sort anchor not found");

    let mut w3 = CodeWriter::new();
    w3.text(
        r#"fn sort_col_expr(engine: Engine, col: &str, text_case: Option<&str>) -> String {
    match (text_case, engine) {
        (Some("insensitive"), Engine::Postgres) => format!("LOWER({col} COLLATE \"C\")"),
        (Some("sensitive"), Engine::Postgres) => format!("{col} COLLATE \"C\""),
        (Some("insensitive"), Engine::Sqlite) => format!("LOWER({col}) COLLATE BINARY"),
        (Some("sensitive"), Engine::Sqlite) => format!("{col} COLLATE BINARY"),
        _ => col.to_string(),
    }
}

fn push_sort_param(sql: &mut Sql, b: Bind, c: &Column, text_case: Option<&str>) {
    match (text_case, sql.engine) {
        (Some("insensitive"), Engine::Postgres) => {
            sql.push("LOWER(");
            sql.param(b, c);
            sql.push(" COLLATE \"C\")");
        }
        (Some("sensitive"), Engine::Postgres) => {
            sql.param(b, c);
            sql.push(" COLLATE \"C\"");
        }
        (Some("insensitive"), Engine::Sqlite) => {
            sql.push("LOWER(");
            sql.param(b, c);
            sql.push(") COLLATE BINARY");
        }
        (Some("sensitive"), Engine::Sqlite) => {
            sql.param(b, c);
            sql.push(" COLLATE BINARY");
        }
        _ => sql.param(b, c),
    }
}

fn where_keyset(
    sql: &mut Sql,
    table: &Table,
    keys: &[Sort],
    values: &[Value],
) -> Result<(), StoreError> {
    if keys.len() != values.len() {
        return Err(bad("after", "marker length does not match sort keys"));
    }
    let mut has_leading_bound = false;
    if keys.len() > 1 {
        let first_key = &keys[0];
        let first_val = &values[0];
        let fc = *table.column(&first_key.field)?;
        let fcol = quote(fc.column);
        let fexpr = sort_col_expr(sql.engine, &fcol, first_key.text_case.as_deref());
        if first_val.is_null() {
            if !first_key.descending {
                sql.push(&format!("({fcol} IS NULL AND "));
                has_leading_bound = true;
            }
        } else if first_key.descending {
            let b = scalar_bind(sql.engine, &first_key.field, fc.kind, first_val)?;
            sql.push(&format!("({fexpr} <= "));
            push_sort_param(sql, b, &fc, first_key.text_case.as_deref());
            sql.push(" AND ");
            has_leading_bound = true;
        } else if table.identity.contains(&first_key.field.as_str()) {
            let b = scalar_bind(sql.engine, &first_key.field, fc.kind, first_val)?;
            sql.push(&format!("({fexpr} >= "));
            push_sort_param(sql, b, &fc, first_key.text_case.as_deref());
            sql.push(" AND ");
            has_leading_bound = true;
        }
    }
    let mut branch_count = 0usize;
    sql.push("(");
    for (i, (key, val)) in keys.iter().zip(values.iter()).enumerate() {
        if !key.descending && val.is_null() {
            // ASC NULLS LAST: nothing is strictly greater than NULL; only deeper tie-break keys step.
            continue;
        }
        if branch_count > 0 {
            sql.push(" OR ");
        }
        branch_count += 1;
        sql.push("(");
        for (j, (pk, pv)) in keys[..i].iter().zip(values[..i].iter()).enumerate() {
            if j > 0 {
                sql.push(" AND ");
            }
            let pc = *table.column(&pk.field)?;
            let pcol = quote(pc.column);
            if pv.is_null() {
                sql.push(&format!("{pcol} IS NULL"));
            } else {
                let pexpr = sort_col_expr(sql.engine, &pcol, pk.text_case.as_deref());
                let b = scalar_bind(sql.engine, &pk.field, pc.kind, pv)?;
                sql.push(&format!("{pexpr} = "));
                push_sort_param(sql, b, &pc, pk.text_case.as_deref());
            }
        }
        if i > 0 {
            sql.push(" AND ");
        }
        let c = *table.column(&key.field)?;
        let col = quote(c.column);
        let expr = sort_col_expr(sql.engine, &col, key.text_case.as_deref());
        if !key.descending {
            let b = scalar_bind(sql.engine, &key.field, c.kind, val)?;
            if table.identity.contains(&key.field.as_str()) {
                sql.push(&format!("{expr} > "));
                push_sort_param(sql, b, &c, key.text_case.as_deref());
            } else {
                sql.push(&format!("({expr} > "));
                push_sort_param(sql, b, &c, key.text_case.as_deref());
                sql.push(&format!(" OR {col} IS NULL)"));
            }
        } else if val.is_null() {
            sql.push(&format!("{col} IS NOT NULL"));
        } else {
            let b = scalar_bind(sql.engine, &key.field, c.kind, val)?;
            sql.push(&format!("{expr} < "));
            push_sort_param(sql, b, &c, key.text_case.as_deref());
        }
        sql.push(")");
    }
    if branch_count == 0 {
        sql.push("1 = 0");
    }
    sql.push(")");
    if has_leading_bound {
        sql.push(")");
    }
    Ok(())
}

/// The rows a query selects, in its order and page.
pub async fn list<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    query: &Query,
) -> Result<Vec<T>, StoreError> {
    let table = table.reader();
    let mut sql = select(c.engine(), table);
    scope(&mut sql, table, true)?;
    let mut has_where = table.discriminator.is_some();
    if let Some(f) = &query.filter {
        sql.push(if has_where { " AND " } else { " WHERE " });
        where_filter(&mut sql, table, f)?;
        has_where = true;
    }
    let keys = effective_sort(&query.sort, table.identity);
    if let Some(after) = &query.after {
        sql.push(if has_where { " AND " } else { " WHERE " });
        where_keyset(&mut sql, table, &keys, after)?;
    }
    if !keys.is_empty() {
        let mut order = Vec::new();
        for s in &keys {
            let col = table.column(&s.field)?;
            let expr = sort_col_expr(sql.engine, &quote(col.column), s.text_case.as_deref());
            // A null sorts as larger than any value.
            order.push(if s.descending {
                format!("{expr} DESC NULLS FIRST")
            } else {
                format!("{expr} ASC NULLS LAST")
            });
        }
        sql.push(&format!(" ORDER BY {}", order.join(", ")));
    }"#,
    );
    let r3 = finish_snippet(w3);
    let s3 = s2.replacen(
        r#"fn where_keyset(
    sql: &mut Sql,
    table: &Table,
    keys: &[Sort],
    values: &[Value],
) -> Result<(), StoreError> {
    if keys.len() != values.len() {
        return Err(bad("after", "marker length does not match sort keys"));
    }
    let mut has_leading_bound = false;
    if keys.len() > 1 {
        let first_key = &keys[0];
        let first_val = &values[0];
        let fc = *table.column(&first_key.field)?;
        let fcol = quote(fc.column);
        if first_val.is_null() {
            if !first_key.descending {
                sql.push(&format!("({fcol} IS NULL AND "));
                has_leading_bound = true;
            }
        } else if first_key.descending {
            let b = scalar_bind(sql.engine, &first_key.field, fc.kind, first_val)?;
            sql.push(&format!("({fcol} <= "));
            sql.param(b, &fc);
            sql.push(" AND ");
            has_leading_bound = true;
        } else if table.identity.contains(&first_key.field.as_str()) {
            let b = scalar_bind(sql.engine, &first_key.field, fc.kind, first_val)?;
            sql.push(&format!("({fcol} >= "));
            sql.param(b, &fc);
            sql.push(" AND ");
            has_leading_bound = true;
        }
    }
    let mut branch_count = 0usize;
    sql.push("(");
    for (i, (key, val)) in keys.iter().zip(values.iter()).enumerate() {
        if !key.descending && val.is_null() {
            // ASC NULLS LAST: nothing is strictly greater than NULL; only deeper tie-break keys step.
            continue;
        }
        if branch_count > 0 {
            sql.push(" OR ");
        }
        branch_count += 1;
        sql.push("(");
        for (j, (pk, pv)) in keys[..i].iter().zip(values[..i].iter()).enumerate() {
            if j > 0 {
                sql.push(" AND ");
            }
            let pc = *table.column(&pk.field)?;
            let pcol = quote(pc.column);
            if pv.is_null() {
                sql.push(&format!("{pcol} IS NULL"));
            } else {
                let b = scalar_bind(sql.engine, &pk.field, pc.kind, pv)?;
                sql.push(&format!("{pcol} = "));
                sql.param(b, &pc);
            }
        }
        if i > 0 {
            sql.push(" AND ");
        }
        let c = *table.column(&key.field)?;
        let col = quote(c.column);
        if !key.descending {
            let b = scalar_bind(sql.engine, &key.field, c.kind, val)?;
            if table.identity.contains(&key.field.as_str()) {
                sql.push(&format!("{col} > "));
                sql.param(b, &c);
            } else {
                sql.push(&format!("({col} > "));
                sql.param(b, &c);
                sql.push(&format!(" OR {col} IS NULL)"));
            }
        } else if val.is_null() {
            sql.push(&format!("{col} IS NOT NULL"));
        } else {
            let b = scalar_bind(sql.engine, &key.field, c.kind, val)?;
            sql.push(&format!("{col} < "));
            sql.param(b, &c);
        }
        sql.push(")");
    }
    if branch_count == 0 {
        sql.push("1 = 0");
    }
    sql.push(")");
    if has_leading_bound {
        sql.push(")");
    }
    Ok(())
}

/// The rows a query selects, in its order and page.
pub async fn list<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    query: &Query,
) -> Result<Vec<T>, StoreError> {
    let table = table.reader();
    let mut sql = select(c.engine(), table);
    scope(&mut sql, table, true)?;
    let mut has_where = table.discriminator.is_some();
    if let Some(f) = &query.filter {
        sql.push(if has_where { " AND " } else { " WHERE " });
        where_filter(&mut sql, table, f)?;
        has_where = true;
    }
    let keys = effective_sort(&query.sort, table.identity);
    if let Some(after) = &query.after {
        sql.push(if has_where { " AND " } else { " WHERE " });
        where_keyset(&mut sql, table, &keys, after)?;
    }
    if !keys.is_empty() {
        let mut order = Vec::new();
        for s in &keys {
            let col = table.column(&s.field)?;
            // A null sorts as larger than any value.
            order.push(if s.descending {
                format!("{} DESC NULLS FIRST", quote(col.column))
            } else {
                format!("{} ASC NULLS LAST", quote(col.column))
            });
        }
        sql.push(&format!(" ORDER BY {}", order.join(", ")));
    }"#,
        &r3,
        1,
    );
    assert_ne!(s3, s2, "store.rs list anchor not found");
    s3
}
