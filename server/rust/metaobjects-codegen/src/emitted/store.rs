//! Data access over sqlx for the `repository` generator's crates: a table described as data,
//! the list query (the nine filter operators, sort and paging), and the reads and writes on
//! Postgres and SQLite.
//!
//! A row is read into the JSON a model type deserializes from, and a body a caller sends is
//! serialized to JSON and bound column by column, so the model types stay free of sqlx and a
//! store crate is a table descriptor and a few typed functions over this one.
//!
//! The wire forms are the ones every port's runtime reads and writes
//! (`fixtures/persistence-conformance/normalization.md`): on SQLite a boolean is `0`/`1`, a
//! duration is its length in microseconds, a JSON value and an array are JSON text, and a
//! timestamp is the text the caller sent. A null sorts after every value (ascending) and
//! before every value (descending) on both engines.

use std::fmt;
use std::future::Future;

/// What a generated row type implements its reading and writing with.
pub use {serde, serde_json};

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

/// How a column holds its value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Text,
    Int,
    Long,
    Double,
    Float,
    Bool,
    Decimal,
    Date,
    Time,
    /// A wall-clock timestamp (`@localTime`): no zone.
    Timestamp,
    /// An instant, read back in UTC.
    TimestampTz,
    Uuid,
    Inet,
    Duration,
    /// A value object or a map, stored as one JSON column.
    Json,
    /// An enum stored as an integer (`@intValueMap`): each member and its stored value.
    IntEnum(&'static [(&'static str, i64)]),
    /// An enum stored as other text (`@stringValueMap`): each member and its stored text.
    StringEnum(&'static [(&'static str, &'static str)]),
}

/// One column of a table: the model field it holds and how.
#[derive(Debug, Clone, Copy)]
pub struct Column {
    /// The field's name in the model, which is its name on the wire.
    pub field: &'static str,
    /// The column's name in the database.
    pub column: &'static str,
    pub kind: Kind,
    /// An array of `kind`: a native array on Postgres, JSON text on SQLite. An array of
    /// value objects is one `Json` column instead.
    pub array: bool,
    /// The column's own SQL type when the model names one (`@dbColumnType`), as a string held
    /// in a `uuid` or `jsonb` column: Postgres casts to it on a write and back on a read.
    pub stored_as: Option<&'static str>,
}

impl Column {
    /// A column holding one value of `kind`.
    pub const fn new(field: &'static str, column: &'static str, kind: Kind) -> Column {
        Column { field, column, kind, array: false, stored_as: None }
    }

    /// A column holding a list of `kind`.
    pub const fn list(field: &'static str, column: &'static str, kind: Kind) -> Column {
        Column { field, column, kind, array: true, stored_as: None }
    }

    /// A column holding one value of `kind` in its own SQL type `ty`.
    pub const fn typed(
        field: &'static str,
        column: &'static str,
        kind: Kind,
        ty: &'static str,
    ) -> Column {
        Column { field, column, kind, array: false, stored_as: Some(ty) }
    }

    /// A column holding a list of `kind` in its own SQL type `ty` (of each element).
    pub const fn typed_list(
        field: &'static str,
        column: &'static str,
        kind: Kind,
        ty: &'static str,
    ) -> Column {
        Column { field, column, kind, array: true, stored_as: Some(ty) }
    }
}

/// A table or view a store reads, and writes when it is writable.
#[derive(Debug, Clone, Copy)]
pub struct Table {
    /// The object's name in the model, for messages.
    pub object: &'static str,
    pub schema: Option<&'static str>,
    pub name: &'static str,
    /// The field of the primary key; `None` for a keyless view.
    pub key: Option<&'static str>,
    /// Every field of the primary identity, which ends a list's order; empty for a keyless view.
    pub identity: &'static [&'static str],
    pub columns: &'static [Column],
    pub writable: bool,
    /// For a subtype of a single-table hierarchy: the discriminator field and this subtype's
    /// stored value. Every read and write is scoped to it, and a create sets it.
    pub discriminator: Option<(&'static str, &'static str)>,
    /// The view the rows are read from, when it is not this table (an entity that writes a
    /// table and reads a view, carrying the derived fields the table does not store). Every
    /// read goes to it, and a write reads its row back from it.
    pub read: Option<&'static Table>,
}

impl Table {
    /// What the rows are read from: the read view, else the table itself.
    pub fn reader(&self) -> &Table {
        self.read.unwrap_or(self)
    }

    /// The column of a model field.
    pub fn column(&self, field: &str) -> Result<&Column, StoreError> {
        self.columns.iter().find(|c| c.field == field).ok_or_else(|| StoreError::UnknownField {
            object: self.object,
            field: field.to_string(),
        })
    }

    fn key_column(&self) -> Result<&Column, StoreError> {
        match self.key {
            Some(k) => self.column(k),
            None => Err(StoreError::Unsupported(format!("{} has no primary key", self.object))),
        }
    }

    fn require_writable(&self) -> Result<(), StoreError> {
        if self.writable {
            Ok(())
        } else {
            Err(StoreError::Unsupported(format!("{} is read-only", self.object)))
        }
    }
}

/// The junction of a many-to-many relationship: the table and the two columns that hold the
/// keys of the rows it relates.
#[derive(Debug, Clone, Copy)]
pub struct Through {
    pub schema: Option<&'static str>,
    pub name: &'static str,
    /// The column that holds the key of the row the relationship is navigated from.
    pub source: Column,
    /// The column that holds the key of a related row.
    pub target: Column,
    /// An undirected self-join: a row relates each of its two sides to the other, so a row
    /// `(a, b)` answers from `a` and from `b`.
    pub symmetric: bool,
}

/// The junction of a many-to-many relationship one of whose keys has more than one column.
#[derive(Debug, Clone, Copy)]
pub struct CompositeThrough {
    pub schema: Option<&'static str>,
    pub name: &'static str,
    /// Each junction column of the side navigated from, with the field of that row it holds.
    pub source: &'static [(&'static str, &'static str)],
    /// Each junction column of the related side, with the field of the related row it holds.
    pub target: &'static [(&'static str, &'static str)],
    /// An undirected self-join, as in [`Through`].
    pub symmetric: bool,
}

/// A data-access failure.
#[derive(Debug)]
pub enum StoreError {
    /// A query or a body names a field the object does not have.
    UnknownField {
        object: &'static str,
        field: String,
    },
    /// A value does not fit its column, or a filter does not fit its field.
    BadValue {
        field: String,
        message: String,
    },
    /// A stored value the model does not describe.
    Decode {
        field: String,
        message: String,
    },
    Unsupported(String),
    Database(sqlx::Error),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StoreError::UnknownField { object, field } => {
                write!(f, "{object} has no field `{field}`")
            }
            StoreError::BadValue { field, message } => write!(f, "`{field}`: {message}"),
            StoreError::Decode { field, message } => write!(f, "reading `{field}`: {message}"),
            StoreError::Unsupported(m) => f.write_str(m),
            StoreError::Database(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for StoreError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            StoreError::Database(e) => Some(e),
            _ => None,
        }
    }
}

impl From<sqlx::Error> for StoreError {
    fn from(e: sqlx::Error) -> Self {
        StoreError::Database(e)
    }
}

fn bad(field: &str, message: impl Into<String>) -> StoreError {
    StoreError::BadValue { field: field.to_string(), message: message.into() }
}

fn decode_err(field: &str, message: impl fmt::Display) -> StoreError {
    StoreError::Decode { field: field.to_string(), message: message.to_string() }
}

// ---- the list query ------------------------------------------------------------------

/// A filter operator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
    In,
    Like,
    IsNull,
}

impl Op {
    /// The operator of its wire name.
    pub fn of(name: &str) -> Option<Op> {
        Some(match name {
            "eq" => Op::Eq,
            "ne" => Op::Ne,
            "gt" => Op::Gt,
            "gte" => Op::Gte,
            "lt" => Op::Lt,
            "lte" => Op::Lte,
            "in" => Op::In,
            "like" => Op::Like,
            "isNull" => Op::IsNull,
            _ => return None,
        })
    }

    fn sql(self) -> &'static str {
        match self {
            Op::Eq => "=",
            Op::Ne => "<>",
            Op::Gt => ">",
            Op::Gte => ">=",
            Op::Lt => "<",
            Op::Lte => "<=",
            Op::Like => "LIKE",
            Op::In | Op::IsNull => "",
        }
    }
}

/// A condition on a model's fields.
#[derive(Debug, Clone, PartialEq)]
pub enum Filter {
    Field {
        field: String,
        op: Op,
        value: Value,
    },
    /// Every one holds; none is always true.
    And(Vec<Filter>),
    /// At least one holds; none is always false.
    Or(Vec<Filter>),
    /// A case-insensitive substring match of `term` on any of `fields` (text), the list
    /// route's `?search`. `%` and `_` in the term keep their `LIKE` meaning.
    Search {
        term: String,
        fields: Vec<String>,
    },
}

impl Filter {
    pub fn field(field: impl Into<String>, op: Op, value: impl Into<Value>) -> Filter {
        Filter::Field { field: field.into(), op, value: value.into() }
    }

    /// The filter of its JSON form: `{ "<field>": { "<op>": value }, "and": [ ... ], "or": [ ... ] }`,
    /// each key one more condition ANDed with the rest.
    pub fn from_json(value: &Value) -> Result<Filter, StoreError> {
        let Value::Object(map) = value else {
            return Err(bad("filter", "a filter is an object"));
        };
        let mut all = Vec::new();
        for (key, v) in map {
            if key == "and" || key == "or" {
                let Value::Array(items) = v else {
                    return Err(bad(key, format!("`{key}` is a list of filters")));
                };
                let items = items.iter().map(Filter::from_json).collect::<Result<Vec<_>, _>>()?;
                match key.as_str() {
                    "and" => all.extend(items),
                    _ => all.push(Filter::Or(items)),
                }
                continue;
            }
            let Value::Object(ops) = v else {
                return Err(bad(key, "a field's condition is an object of operators"));
            };
            for (op, operand) in ops {
                let op = Op::of(op).ok_or_else(|| bad(key, format!("unknown operator `{op}`")))?;
                all.push(Filter::field(key.clone(), op, operand.clone()));
            }
        }
        Ok(if all.len() == 1 { all.remove(0) } else { Filter::And(all) })
    }
}

/// A transition's `@condition` (ADR-0066 §1): attr.expression's CHECK subset, the six
/// comparisons, the null tests, and, or, not and coalesce, over a model's FIELD names. The
/// guarded update ANDs it into the one statement that makes the move.
#[derive(Debug, Clone, PartialEq)]
pub enum Condition {
    /// One of `eq`, `ne`, `gt`, `gte`, `lt`, `lte`.
    Compare {
        op: Op,
        left: Operand,
        right: Operand,
    },
    /// `isNull`, or `isNotNull` when `not`.
    IsNull {
        operand: Operand,
        not: bool,
    },
    Not(Box<Condition>),
    And(Vec<Condition>),
    Or(Vec<Condition>),
}

/// One side of a comparison in a [`Condition`].
#[derive(Debug, Clone, PartialEq)]
pub enum Operand {
    Field(String),
    /// A literal: compared with a field, it is written in the form that field's column stores
    /// (an int-backed enum's member is its integer), as a filter value is.
    Value(Value),
    Coalesce(Vec<Operand>),
}

impl Condition {
    /// The condition of its JSON form, a node of the `@condition` grammar. A node outside the
    /// grammar is refused rather than dropped: a guard that loses its condition makes a move the
    /// model forbids.
    pub fn from_json(node: &Value) -> Result<Condition, StoreError> {
        let op = node.get("op").and_then(Value::as_str).unwrap_or("");
        let arg = |key: &str| {
            node.get(key).ok_or_else(|| bad("condition", format!("`{op}` takes `{key}`")))
        };
        let args = || match node.get("args") {
            Some(Value::Array(items)) => items.iter().map(Condition::from_json).collect(),
            _ => Err(bad("condition", format!("`{op}` takes a list `args`"))),
        };
        Ok(match op {
            "and" => Condition::And(args()?),
            "or" => Condition::Or(args()?),
            "not" => Condition::Not(Box::new(Condition::from_json(arg("arg")?)?)),
            "isNull" | "isNotNull" => Condition::IsNull {
                operand: Operand::from_json(arg("arg")?)?,
                not: op == "isNotNull",
            },
            _ => match Op::of(op) {
                Some(o @ (Op::Eq | Op::Ne | Op::Gt | Op::Gte | Op::Lt | Op::Lte)) => {
                    Condition::Compare {
                        op: o,
                        left: Operand::from_json(arg("left")?)?,
                        right: Operand::from_json(arg("right")?)?,
                    }
                }
                _ => {
                    return Err(bad(
                        "condition",
                        format!("{node} is not a condition the guarded update can apply"),
                    ));
                }
            },
        })
    }
}

impl Operand {
    /// The operand of its JSON form: `{ "field": name }`, `{ "value": literal }` or
    /// `{ "fn": "coalesce", "args": [ ... ] }`.
    pub fn from_json(node: &Value) -> Result<Operand, StoreError> {
        if let Some(field) = node.get("field").and_then(Value::as_str) {
            return Ok(Operand::Field(field.to_string()));
        }
        if let Some(v) = node.get("value") {
            return Ok(Operand::Value(v.clone()));
        }
        if let (Some("coalesce"), Some(Value::Array(items))) =
            (node.get("fn").and_then(Value::as_str), node.get("args"))
        {
            return Ok(Operand::Coalesce(
                items.iter().map(Operand::from_json).collect::<Result<_, _>>()?,
            ));
        }
        Err(bad("condition", format!("{node} is not an operand the guarded update can apply")))
    }

    /// The field whose stored form a literal compared with this operand takes: the field
    /// itself, or a coalesce's first field.
    fn stored_field(&self) -> Option<&str> {
        match self {
            Operand::Field(f) => Some(f),
            Operand::Value(_) => None,
            Operand::Coalesce(items) => items.iter().find_map(Operand::stored_field),
        }
    }
}

/// An order on one field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sort {
    pub field: String,
    pub descending: bool,
}

/// What a list reads: a filter, an order, an optional keyset cursor, and a page.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Query {
    pub filter: Option<Filter>,
    pub sort: Vec<Sort>,
    pub limit: Option<u64>,
    pub offset: Option<u64>,
    /// Decoded keyset marker values matching [`effective_sort`], one per key.
    pub after: Option<Vec<Value>>,
}

/// The sort keys followed by the `identity` fields not already named, ascending.
pub fn effective_sort(sort: &[Sort], identity: &[&str]) -> Vec<Sort> {
    let mut keys = sort.to_vec();
    for field in identity {
        if !keys.iter().any(|s| s.field == *field) {
            keys.push(Sort { field: field.to_string(), descending: false });
        }
    }
    keys
}

// ---- connections ---------------------------------------------------------------------

/// The engine a connection talks to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    Postgres,
    Sqlite,
}

/// A value bound to a placeholder.
#[derive(Debug, Clone, PartialEq)]
pub enum Bind {
    Null,
    Bool(bool),
    Int(i64),
    Real(f64),
    Text(String),
    Ints(Vec<i64>),
    Texts(Vec<String>),
}

/// A database connection a store runs on: a Postgres or a SQLite connection, or a
/// transaction on one (`&mut *tx`).
pub trait Conn: Send {
    fn engine(&self) -> Engine;

    /// Runs `sql` and reads every row, each column decoded as `columns` says, in order.
    fn rows<'a>(
        &'a mut self,
        sql: &'a str,
        binds: Vec<Bind>,
        columns: &'a [Column],
    ) -> impl Future<Output = Result<Vec<Map<String, Value>>, StoreError>> + Send + 'a;

    /// Runs `sql` and reads the one integer its one row holds.
    fn scalar<'a>(
        &'a mut self,
        sql: &'a str,
        binds: Vec<Bind>,
    ) -> impl Future<Output = Result<i64, StoreError>> + Send + 'a;

    /// Runs `sql` and answers the number of rows it changed.
    fn execute<'a>(
        &'a mut self,
        sql: &'a str,
        binds: Vec<Bind>,
    ) -> impl Future<Output = Result<u64, StoreError>> + Send + 'a;
}

/// A statement as it is built: its text and its binds, numbered for the engine.
struct Sql {
    engine: Engine,
    text: String,
    binds: Vec<Bind>,
}

impl Sql {
    fn new(engine: Engine) -> Self {
        Sql { engine, text: String::new(), binds: Vec::new() }
    }

    fn push(&mut self, s: &str) {
        self.text.push_str(s);
    }

    /// A placeholder for `bind`, cast to the column's type on Postgres.
    fn param(&mut self, bind: Bind, column: &Column) {
        self.binds.push(bind);
        match self.engine {
            Engine::Postgres => {
                let n = self.binds.len();
                let ty = pg_type(column);
                self.text.push_str(&format!("CAST(${n} AS {ty})"));
            }
            Engine::Sqlite => self.text.push('?'),
        }
    }

    /// A placeholder for a literal with no column to take its type from.
    fn raw_param(&mut self, bind: Bind) {
        self.binds.push(bind);
        match self.engine {
            Engine::Postgres => self.text.push_str(&format!("${}", self.binds.len())),
            Engine::Sqlite => self.text.push('?'),
        }
    }
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn qualified(schema: Option<&str>, name: &str) -> String {
    match schema {
        Some(s) => format!("{}.{}", quote(s), quote(name)),
        None => quote(name),
    }
}

fn table_ref(table: &Table) -> String {
    qualified(table.schema, table.name)
}

fn pg_type(c: &Column) -> String {
    if let Some(ty) = c.stored_as {
        return if c.array { format!("{ty}[]") } else { ty.to_string() };
    }
    logical_pg_type(c)
}

/// The Postgres type the model's `kind` reads as.
fn logical_pg_type(c: &Column) -> String {
    let base = match c.kind {
        Kind::Text | Kind::StringEnum(_) => "text",
        Kind::Int | Kind::IntEnum(_) => "integer",
        Kind::Long => "bigint",
        Kind::Double => "double precision",
        Kind::Float => "real",
        Kind::Bool => "boolean",
        Kind::Decimal => "numeric",
        Kind::Date => "date",
        Kind::Time => "time",
        Kind::Timestamp => "timestamp",
        Kind::TimestampTz => "timestamptz",
        Kind::Uuid => "uuid",
        Kind::Inet => "inet",
        Kind::Duration => "interval",
        Kind::Json => return "jsonb".to_string(),
    };
    if c.array {
        format!("{base}[]")
    } else {
        base.to_string()
    }
}

/// What a SELECT reads for a column: on Postgres an exact decimal and a uuid as text, an
/// address without its netmask, and a column of its own SQL type as the type of its kind. A
/// view's number is read as the type of its kind too, because the view's SQL decides its
/// column's type (`AVG` of an integer is `NUMERIC` on Postgres).
fn read_expr(engine: Engine, table: &Table, c: &Column) -> String {
    let col = quote(c.column);
    let view_number = !table.writable
        && !c.array
        && matches!(c.kind, Kind::Int | Kind::Long | Kind::Double | Kind::Float);
    if engine == Engine::Postgres && (c.stored_as.is_some() || view_number) {
        return format!("CAST({col} AS {})", logical_pg_type(c));
    }
    match (engine, c.kind, c.array) {
        (Engine::Postgres, Kind::Decimal | Kind::Uuid, false) => format!("{col}::text"),
        (Engine::Postgres, Kind::Decimal | Kind::Uuid, true) => format!("{col}::text[]"),
        (Engine::Postgres, Kind::Inet, false) => format!("host({col})"),
        _ => col,
    }
}

fn select_list(engine: Engine, table: &Table) -> String {
    table.columns.iter().map(|c| read_expr(engine, table, c)).collect::<Vec<_>>().join(", ")
}

// ---- binding a JSON value ----------------------------------------------------------------

fn text_of<'v>(field: &str, v: &'v Value, what: &str) -> Result<&'v str, StoreError> {
    v.as_str().ok_or_else(|| bad(field, format!("{what} is a string")))
}

fn int_of(field: &str, v: &Value) -> Result<i64, StoreError> {
    if let Some(i) = v.as_i64() {
        return Ok(i);
    }
    // A 64-bit value may arrive as its base-10 text, so it survives a JSON number.
    if let Some(i) = v.as_str().and_then(|s| s.parse::<i64>().ok()) {
        return Ok(i);
    }
    Err(bad(field, "an integer is a number or its base-10 text"))
}

/// The bind of one value of a column of `kind`.
fn scalar_bind(engine: Engine, field: &str, kind: Kind, v: &Value) -> Result<Bind, StoreError> {
    if v.is_null() {
        return Ok(Bind::Null);
    }
    Ok(match kind {
        Kind::Text | Kind::Date | Kind::Time | Kind::Timestamp | Kind::TimestampTz | Kind::Inet => {
            Bind::Text(text_of(field, v, "the value")?.to_string())
        }
        // A UUID's canonical text is lower case, which is what Postgres reads back too.
        Kind::Uuid => Bind::Text(text_of(field, v, "a UUID")?.to_ascii_lowercase()),
        Kind::Int | Kind::Long => Bind::Int(int_of(field, v)?),
        Kind::Double | Kind::Float => {
            Bind::Real(v.as_f64().ok_or_else(|| bad(field, "a number is a JSON number"))?)
        }
        Kind::Bool => {
            let b = v.as_bool().ok_or_else(|| bad(field, "a boolean is true or false"))?;
            match engine {
                Engine::Postgres => Bind::Bool(b),
                Engine::Sqlite => Bind::Int(i64::from(b)),
            }
        }
        Kind::Decimal => match v {
            Value::String(s) => {
                let d =
                    meta_support::wire::Decimal::parse(s).map_err(|e| bad(field, e.to_string()))?;
                Bind::Text(d.as_str().to_string())
            }
            Value::Number(n) => Bind::Text(n.to_string()),
            _ => return Err(bad(field, "a decimal is a string or a number")),
        },
        Kind::Duration => {
            let text = text_of(field, v, "a duration")?;
            let d =
                meta_support::wire::Duration::parse(text).map_err(|e| bad(field, e.to_string()))?;
            match engine {
                // In microseconds, the interval's own resolution: Postgres reads no sign on an
                // ISO duration.
                Engine::Postgres => Bind::Text(format!("{} microseconds", d.nanos() / 1000)),
                Engine::Sqlite => Bind::Int(
                    i64::try_from(d.nanos() / 1000)
                        .map_err(|_| bad(field, "the duration is too long"))?,
                ),
            }
        }
        Kind::Json => Bind::Text(v.to_string()),
        Kind::StringEnum(map) => {
            let symbol = text_of(field, v, "an enum member")?;
            let stored = map
                .iter()
                .find(|(m, _)| *m == symbol)
                .map(|(_, t)| *t)
                .ok_or_else(|| bad(field, format!("`{symbol}` is not a member")))?;
            Bind::Text(stored.to_string())
        }
        Kind::IntEnum(map) => {
            let symbol = text_of(field, v, "an enum member")?;
            let stored = map
                .iter()
                .find(|(m, _)| *m == symbol)
                .map(|(_, i)| *i)
                .ok_or_else(|| bad(field, format!("`{symbol}` is not a member")))?;
            Bind::Int(stored)
        }
    })
}

/// The bind of a column's value: an array is bound whole.
fn bind_of(engine: Engine, c: &Column, v: &Value) -> Result<Bind, StoreError> {
    if !c.array || v.is_null() {
        return scalar_bind(engine, c.field, c.kind, v);
    }
    let Value::Array(items) = v else {
        return Err(bad(c.field, "the value is a list"));
    };
    let binds = items
        .iter()
        .map(|item| scalar_bind(engine, c.field, c.kind, item))
        .collect::<Result<Vec<_>, _>>()?;
    match engine {
        Engine::Sqlite => {
            let stored: Vec<Value> = binds
                .into_iter()
                .map(|b| match b {
                    Bind::Null => Value::Null,
                    Bind::Bool(b) => Value::Bool(b),
                    Bind::Int(i) => Value::from(i),
                    Bind::Real(r) => Value::from(r),
                    Bind::Text(t) => Value::String(t),
                    Bind::Ints(_) | Bind::Texts(_) => Value::Null,
                })
                .collect();
            Ok(Bind::Text(Value::Array(stored).to_string()))
        }
        Engine::Postgres => {
            if binds.iter().all(|b| matches!(b, Bind::Int(_))) {
                Ok(Bind::Ints(
                    binds.into_iter().map(|b| if let Bind::Int(i) = b { i } else { 0 }).collect(),
                ))
            } else if binds.iter().all(|b| matches!(b, Bind::Text(_))) {
                Ok(Bind::Texts(
                    binds
                        .into_iter()
                        .map(|b| if let Bind::Text(t) = b { t } else { String::new() })
                        .collect(),
                ))
            } else {
                Err(StoreError::Unsupported(format!("`{}`: an array of this type", c.field)))
            }
        }
    }
}

// ---- decoding a stored value ---------------------------------------------------------------

fn int_enum_member(field: &str, map: &[(&str, i64)], stored: i64) -> Result<Value, StoreError> {
    map.iter()
        .find(|(_, i)| *i == stored)
        .map(|(m, _)| Value::String((*m).to_string()))
        .ok_or_else(|| decode_err(field, format!("the stored value {stored} is no member")))
}

fn string_enum_member(
    field: &str,
    map: &[(&str, &str)],
    stored: &str,
) -> Result<Value, StoreError> {
    map.iter()
        .find(|(_, t)| *t == stored)
        .map(|(m, _)| Value::String((*m).to_string()))
        .ok_or_else(|| decode_err(field, format!("the stored value `{stored}` is no member")))
}

fn decimal_text(field: &str, text: &str) -> Result<Value, StoreError> {
    meta_support::wire::Decimal::parse(text)
        .map(|d| Value::String(d.as_str().to_string()))
        .map_err(|e| decode_err(field, e))
}

fn decimal_real(field: &str, r: f64) -> Result<Value, StoreError> {
    meta_support::wire::Decimal::from_f64(r)
        .map(|d| Value::String(d.as_str().to_string()))
        .ok_or_else(|| decode_err(field, "a decimal must be finite"))
}

fn duration_nanos(nanos: i128) -> Value {
    Value::String(meta_support::wire::Duration::from_nanos(nanos).to_string())
}

fn number(field: &str, r: f64) -> Result<Value, StoreError> {
    serde_json::Number::from_f64(r)
        .map(Value::Number)
        .ok_or_else(|| decode_err(field, "a number must be finite"))
}

#[cfg(feature = "postgres")]
mod pg {
    use super::*;
    use chrono::Timelike;
    use sqlx::postgres::types::PgInterval;
    use sqlx::postgres::{PgArguments, PgRow};
    use sqlx::{Arguments, Row};

    fn args(binds: Vec<Bind>) -> Result<PgArguments, StoreError> {
        let mut a = PgArguments::default();
        for b in binds {
            let r = match b {
                Bind::Null => a.add(Option::<String>::None),
                Bind::Bool(v) => a.add(v),
                Bind::Int(v) => a.add(v),
                Bind::Real(v) => a.add(v),
                Bind::Text(v) => a.add(v),
                Bind::Ints(v) => a.add(v),
                Bind::Texts(v) => a.add(v),
            };
            r.map_err(|e| StoreError::Database(sqlx::Error::Encode(e)))?;
        }
        Ok(a)
    }

    /// The fractional seconds of a time: `.` and the digits without trailing zeros, or nothing
    /// for a whole second.
    /// The fraction of a second on the wire: milliseconds, truncated, with no trailing zeros
    /// and no dot when there are none (normalization.md).
    fn fraction(nanos: u32) -> String {
        let millis = nanos / 1_000_000;
        if millis == 0 {
            return String::new();
        }
        let digits = format!("{millis:03}");
        format!(".{}", digits.trim_end_matches('0'))
    }

    fn get<'r, T: sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres>>(
        row: &'r PgRow,
        i: usize,
        field: &str,
    ) -> Result<Option<T>, StoreError> {
        row.try_get::<Option<T>, _>(i).map_err(|e| decode_err(field, e))
    }

    fn scalar(row: &PgRow, i: usize, c: &Column) -> Result<Value, StoreError> {
        let f = c.field;
        let v = match c.kind {
            Kind::Text | Kind::Decimal | Kind::Uuid | Kind::Inet | Kind::StringEnum(_) => {
                match (get::<String>(row, i, f)?, c.kind) {
                    (None, _) => Value::Null,
                    (Some(s), Kind::Decimal) => decimal_text(f, &s)?,
                    (Some(s), Kind::StringEnum(map)) => string_enum_member(f, map, &s)?,
                    (Some(s), _) => Value::String(s),
                }
            }
            Kind::Int => get::<i32>(row, i, f)?.map_or(Value::Null, Value::from),
            Kind::IntEnum(map) => match get::<i32>(row, i, f)? {
                None => Value::Null,
                Some(s) => int_enum_member(f, map, i64::from(s))?,
            },
            Kind::Long => get::<i64>(row, i, f)?.map_or(Value::Null, Value::from),
            Kind::Double => match get::<f64>(row, i, f)? {
                None => Value::Null,
                Some(r) => number(f, r)?,
            },
            Kind::Float => match get::<f32>(row, i, f)? {
                None => Value::Null,
                // The shortest text of the f32, so 0.1 reads back as 0.1 and not its f64 widening.
                Some(r) => number(f, r.to_string().parse::<f64>().unwrap_or(f64::from(r)))?,
            },
            Kind::Bool => get::<bool>(row, i, f)?.map_or(Value::Null, Value::Bool),
            Kind::Date => get::<chrono::NaiveDate>(row, i, f)?
                .map_or(Value::Null, |d| Value::String(d.format("%Y-%m-%d").to_string())),
            Kind::Time => get::<chrono::NaiveTime>(row, i, f)?.map_or(Value::Null, |t| {
                Value::String(format!("{}{}", t.format("%H:%M:%S"), fraction(t.nanosecond())))
            }),
            Kind::Timestamp => get::<chrono::NaiveDateTime>(row, i, f)?.map_or(Value::Null, |t| {
                Value::String(format!(
                    "{}{}",
                    t.format("%Y-%m-%dT%H:%M:%S"),
                    fraction(t.nanosecond())
                ))
            }),
            Kind::TimestampTz => {
                get::<chrono::DateTime<chrono::Utc>>(row, i, f)?.map_or(Value::Null, |t| {
                    Value::String(format!(
                        "{}{}Z",
                        t.format("%Y-%m-%dT%H:%M:%S"),
                        fraction(t.nanosecond())
                    ))
                })
            }
            Kind::Duration => match get::<PgInterval>(row, i, f)? {
                None => Value::Null,
                Some(iv) if iv.months != 0 => {
                    return Err(decode_err(f, "an interval with months has no fixed length"));
                }
                Some(iv) => duration_nanos(
                    i128::from(iv.days) * 86_400_000_000_000 + i128::from(iv.microseconds) * 1000,
                ),
            },
            Kind::Json => get::<Value>(row, i, f)?.unwrap_or(Value::Null),
        };
        Ok(v)
    }

    fn array(row: &PgRow, i: usize, c: &Column) -> Result<Value, StoreError> {
        let f = c.field;
        let items: Option<Vec<Value>> = match c.kind {
            Kind::Int => {
                get::<Vec<i32>>(row, i, f)?.map(|v| v.into_iter().map(Value::from).collect())
            }
            Kind::IntEnum(map) => match get::<Vec<i32>>(row, i, f)? {
                None => None,
                Some(v) => Some(
                    v.into_iter()
                        .map(|s| int_enum_member(f, map, i64::from(s)))
                        .collect::<Result<_, _>>()?,
                ),
            },
            Kind::Long => {
                get::<Vec<i64>>(row, i, f)?.map(|v| v.into_iter().map(Value::from).collect())
            }
            Kind::Text | Kind::Uuid => {
                get::<Vec<String>>(row, i, f)?.map(|v| v.into_iter().map(Value::String).collect())
            }
            Kind::Decimal => match get::<Vec<String>>(row, i, f)? {
                None => None,
                Some(v) => Some(v.iter().map(|s| decimal_text(f, s)).collect::<Result<_, _>>()?),
            },
            Kind::StringEnum(map) => match get::<Vec<String>>(row, i, f)? {
                None => None,
                Some(v) => Some(
                    v.iter().map(|s| string_enum_member(f, map, s)).collect::<Result<_, _>>()?,
                ),
            },
            Kind::Bool => {
                get::<Vec<bool>>(row, i, f)?.map(|v| v.into_iter().map(Value::Bool).collect())
            }
            _ => {
                return Err(StoreError::Unsupported(format!("`{f}`: an array of this type")));
            }
        };
        Ok(items.map_or(Value::Null, Value::Array))
    }

    fn decode(row: &PgRow, columns: &[Column]) -> Result<Map<String, Value>, StoreError> {
        let mut out = Map::new();
        for (i, c) in columns.iter().enumerate() {
            let v = if c.array { array(row, i, c)? } else { scalar(row, i, c)? };
            out.insert(c.field.to_string(), v);
        }
        Ok(out)
    }

    impl Conn for sqlx::PgConnection {
        fn engine(&self) -> Engine {
            Engine::Postgres
        }

        async fn rows<'a>(
            &'a mut self,
            sql: &'a str,
            binds: Vec<Bind>,
            columns: &'a [Column],
        ) -> Result<Vec<Map<String, Value>>, StoreError> {
            let rows = sqlx::query_with(sql, args(binds)?).fetch_all(&mut *self).await?;
            rows.iter().map(|r| decode(r, columns)).collect()
        }

        async fn scalar<'a>(
            &'a mut self,
            sql: &'a str,
            binds: Vec<Bind>,
        ) -> Result<i64, StoreError> {
            let row = sqlx::query_with(sql, args(binds)?).fetch_one(&mut *self).await?;
            Ok(row.try_get::<i64, _>(0)?)
        }

        async fn execute<'a>(
            &'a mut self,
            sql: &'a str,
            binds: Vec<Bind>,
        ) -> Result<u64, StoreError> {
            let done = sqlx::query_with(sql, args(binds)?).execute(&mut *self).await?;
            Ok(done.rows_affected())
        }
    }
}

#[cfg(feature = "sqlite")]
mod sqlite {
    use super::*;
    use sqlx::sqlite::{SqliteArguments, SqliteRow};
    use sqlx::{Arguments, Row, TypeInfo, ValueRef};

    fn args(binds: Vec<Bind>) -> Result<SqliteArguments<'static>, StoreError> {
        let mut a = SqliteArguments::default();
        for b in binds {
            let r = match b {
                Bind::Null => a.add(Option::<String>::None),
                Bind::Bool(v) => a.add(i64::from(v)),
                Bind::Int(v) => a.add(v),
                Bind::Real(v) => a.add(v),
                Bind::Text(v) => a.add(v),
                Bind::Ints(v) => a.add(Value::from(v).to_string()),
                Bind::Texts(v) => a.add(Value::from(v).to_string()),
            };
            r.map_err(|e| StoreError::Database(sqlx::Error::Encode(e)))?;
        }
        Ok(a)
    }

    /// One stored value, by the storage class SQLite gave it.
    enum Stored {
        Null,
        Int(i64),
        Real(f64),
        Text(String),
    }

    fn stored(row: &SqliteRow, i: usize, field: &str) -> Result<Stored, StoreError> {
        let raw = row.try_get_raw(i).map_err(|e| decode_err(field, e))?;
        if raw.is_null() {
            return Ok(Stored::Null);
        }
        let class = raw.type_info().name().to_string();
        Ok(match class.as_str() {
            "INTEGER" | "BOOLEAN" => {
                Stored::Int(row.try_get::<i64, _>(i).map_err(|e| decode_err(field, e))?)
            }
            "REAL" => Stored::Real(row.try_get::<f64, _>(i).map_err(|e| decode_err(field, e))?),
            _ => Stored::Text(row.try_get::<String, _>(i).map_err(|e| decode_err(field, e))?),
        })
    }

    fn from_stored(field: &str, kind: Kind, s: Stored) -> Result<Value, StoreError> {
        Ok(match (kind, s) {
            (_, Stored::Null) => Value::Null,
            (Kind::Bool, Stored::Int(i)) => Value::Bool(i != 0),
            (Kind::IntEnum(map), Stored::Int(i)) => int_enum_member(field, map, i)?,
            (Kind::StringEnum(map), Stored::Text(t)) => string_enum_member(field, map, &t)?,
            (Kind::Decimal, Stored::Int(i)) => Value::String(i.to_string()),
            (Kind::Decimal, Stored::Real(r)) => decimal_real(field, r)?,
            (Kind::Decimal, Stored::Text(t)) => decimal_text(field, &t)?,
            (Kind::Duration, Stored::Int(micros)) => duration_nanos(i128::from(micros) * 1000),
            (Kind::Json, Stored::Text(t)) => {
                serde_json::from_str(&t).map_err(|e| decode_err(field, e))?
            }
            (Kind::Int | Kind::Long, Stored::Int(i)) => Value::from(i),
            (Kind::Double | Kind::Float, Stored::Int(i)) => Value::from(i as f64),
            (Kind::Double | Kind::Float, Stored::Real(r)) => number(field, r)?,
            (_, Stored::Text(t)) => Value::String(t),
            (_, Stored::Int(i)) => Value::from(i),
            (_, Stored::Real(r)) => number(field, r)?,
        })
    }

    /// An element of an array column, which is JSON text.
    fn element(field: &str, kind: Kind, v: Value) -> Result<Value, StoreError> {
        let s = match v {
            Value::Null => Stored::Null,
            Value::Bool(b) => Stored::Int(i64::from(b)),
            Value::Number(n) => match n.as_i64() {
                Some(i) => Stored::Int(i),
                None => Stored::Real(n.as_f64().unwrap_or(f64::NAN)),
            },
            Value::String(t) => Stored::Text(t),
            other => return Ok(other),
        };
        from_stored(field, kind, s)
    }

    fn decode(row: &SqliteRow, columns: &[Column]) -> Result<Map<String, Value>, StoreError> {
        let mut out = Map::new();
        for (i, c) in columns.iter().enumerate() {
            let s = stored(row, i, c.field)?;
            let v = if c.array {
                match s {
                    Stored::Null => Value::Null,
                    Stored::Text(t) => match serde_json::from_str::<Value>(&t)
                        .map_err(|e| decode_err(c.field, e))?
                    {
                        Value::Array(items) => Value::Array(
                            items
                                .into_iter()
                                .map(|v| element(c.field, c.kind, v))
                                .collect::<Result<_, _>>()?,
                        ),
                        _ => return Err(decode_err(c.field, "an array column holds a JSON list")),
                    },
                    _ => return Err(decode_err(c.field, "an array column holds JSON text")),
                }
            } else {
                from_stored(c.field, c.kind, s)?
            };
            out.insert(c.field.to_string(), v);
        }
        Ok(out)
    }

    impl Conn for sqlx::SqliteConnection {
        fn engine(&self) -> Engine {
            Engine::Sqlite
        }

        async fn rows<'a>(
            &'a mut self,
            sql: &'a str,
            binds: Vec<Bind>,
            columns: &'a [Column],
        ) -> Result<Vec<Map<String, Value>>, StoreError> {
            let rows = sqlx::query_with(sql, args(binds)?).fetch_all(&mut *self).await?;
            rows.iter().map(|r| decode(r, columns)).collect()
        }

        async fn scalar<'a>(
            &'a mut self,
            sql: &'a str,
            binds: Vec<Bind>,
        ) -> Result<i64, StoreError> {
            let row = sqlx::query_with(sql, args(binds)?).fetch_one(&mut *self).await?;
            Ok(row.try_get::<i64, _>(0)?)
        }

        async fn execute<'a>(
            &'a mut self,
            sql: &'a str,
            binds: Vec<Bind>,
        ) -> Result<u64, StoreError> {
            let done = sqlx::query_with(sql, args(binds)?).execute(&mut *self).await?;
            Ok(done.rows_affected())
        }
    }
}

// ---- statements ----------------------------------------------------------------------------

fn where_filter(sql: &mut Sql, table: &Table, f: &Filter) -> Result<(), StoreError> {
    match f {
        Filter::And(all) if all.is_empty() => sql.push("1 = 1"),
        Filter::Or(any) if any.is_empty() => sql.push("1 = 0"),
        Filter::And(all) | Filter::Or(all) => {
            let joiner = if matches!(f, Filter::And(_)) { " AND " } else { " OR " };
            sql.push("(");
            for (i, f) in all.iter().enumerate() {
                if i > 0 {
                    sql.push(joiner);
                }
                where_filter(sql, table, f)?;
            }
            sql.push(")");
        }
        Filter::Search { fields, .. } if fields.is_empty() => sql.push("1 = 0"),
        Filter::Search { term, fields } => {
            // Postgres' ILIKE ignores case; SQLite's LIKE already does, for ASCII.
            let like = match sql.engine {
                Engine::Postgres => "ILIKE",
                Engine::Sqlite => "LIKE",
            };
            sql.push("(");
            for (i, field) in fields.iter().enumerate() {
                let c = *table.column(field)?;
                if c.kind != Kind::Text || c.array {
                    return Err(bad(field, "a search matches text"));
                }
                if i > 0 {
                    sql.push(" OR ");
                }
                sql.push(&format!("{} {like} ", quote(c.column)));
                sql.param(Bind::Text(format!("%{term}%")), &c);
            }
            sql.push(")");
        }
        Filter::Field { field, op, value } => {
            let c = *table.column(field)?;
            if (c.array || c.kind == Kind::Json) && *op != Op::IsNull {
                return Err(bad(field, "a list or a JSON value takes only `isNull`"));
            }
            let col = quote(c.column);
            match op {
                Op::IsNull => {
                    let yes = value
                        .as_bool()
                        .ok_or_else(|| bad(field, "`isNull` takes true or false"))?;
                    sql.push(&format!("{col} IS {}NULL", if yes { "" } else { "NOT " }));
                }
                Op::Eq | Op::Ne if value.is_null() => {
                    sql.push(&format!("{col} IS {}NULL", if *op == Op::Ne { "NOT " } else { "" }));
                }
                Op::In => {
                    let Value::Array(items) = value else {
                        return Err(bad(field, "`in` takes a list"));
                    };
                    if items.is_empty() {
                        sql.push("1 = 0");
                        return Ok(());
                    }
                    sql.push(&format!("{col} IN ("));
                    for (i, item) in items.iter().enumerate() {
                        if i > 0 {
                            sql.push(", ");
                        }
                        let b = scalar_bind(sql.engine, field, c.kind, item)?;
                        sql.param(b, &c);
                    }
                    sql.push(")");
                }
                Op::Like => {
                    if c.kind != Kind::Text {
                        return Err(bad(field, "`like` applies to text"));
                    }
                    // `like` is case-sensitive (ADR-0049). SQLite's LIKE ignores ASCII case,
                    // so there the pattern runs as the GLOB it means. On Postgres, ESCAPE '\'
                    // is explicit and non-escaping backslashes are doubled so `\x` and trailing
                    // `\` match a plain backslash without raising 22025.
                    match (sql.engine, scalar_bind(sql.engine, field, c.kind, value)?) {
                        (Engine::Sqlite, Bind::Text(pattern)) => {
                            sql.push(&format!("{col} GLOB "));
                            sql.param(Bind::Text(like_to_glob(&pattern)), &c);
                        }
                        (_, Bind::Text(pattern)) => {
                            sql.push(&format!("{col} LIKE "));
                            sql.param(Bind::Text(normalize_like_pattern(&pattern)), &c);
                            sql.push(" ESCAPE '\\'");
                        }
                        (_, b) => {
                            sql.push(&format!("{col} LIKE "));
                            sql.param(b, &c);
                            sql.push(" ESCAPE '\\'");
                        }
                    }
                }
                _ => {
                    let b = scalar_bind(sql.engine, field, c.kind, value)?;
                    sql.push(&format!("{col} {} ", op.sql()));
                    sql.param(b, &c);
                }
            }
        }
    }
    Ok(())
}

/// Prepare a contract `like` pattern for SQL `LIKE ... ESCAPE '\'`.
///
/// Backslash escapes only `%`, `_`, or `\`; any other backslash (or a trailing one) is a plain
/// backslash and is doubled so SQL engines match it literally.
fn normalize_like_pattern(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len());
    let mut chars = pattern.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.peek().copied() {
                Some(next @ ('%' | '_' | '\\')) => {
                    chars.next();
                    out.push('\\');
                    out.push(next);
                }
                _ => out.push_str("\\\\"),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// A `LIKE` pattern as the GLOB that matches the same text, case-sensitively.
fn like_to_glob(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len());
    let mut chars = pattern.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.peek().copied() {
                Some(next @ ('%' | '_' | '\\')) => {
                    chars.next();
                    out.push(next);
                }
                _ => out.push('\\'),
            }
            continue;
        }
        match ch {
            '%' => out.push('*'),
            '_' => out.push('?'),
            '*' => out.push_str("[*]"),
            '?' => out.push_str("[?]"),
            '[' => out.push_str("[[]"),
            c => out.push(c),
        }
    }
    out
}

fn where_condition(sql: &mut Sql, table: &Table, cond: &Condition) -> Result<(), StoreError> {
    match cond {
        Condition::Compare { op, left, right } => {
            sql.push("(");
            operand_sql(sql, table, left, right.stored_field())?;
            sql.push(&format!(" {} ", op.sql()));
            operand_sql(sql, table, right, left.stored_field())?;
            sql.push(")");
        }
        Condition::IsNull { operand, not } => {
            sql.push("(");
            operand_sql(sql, table, operand, None)?;
            sql.push(&format!(" IS {}NULL)", if *not { "NOT " } else { "" }));
        }
        Condition::Not(inner) => {
            sql.push("(NOT ");
            where_condition(sql, table, inner)?;
            sql.push(")");
        }
        Condition::And(all) | Condition::Or(all) => {
            let (join, empty) = if matches!(cond, Condition::And(_)) {
                (" AND ", "1 = 1")
            } else {
                (" OR ", "1 = 0")
            };
            if all.is_empty() {
                sql.push(empty);
                return Ok(());
            }
            sql.push("(");
            for (i, c) in all.iter().enumerate() {
                if i > 0 {
                    sql.push(join);
                }
                where_condition(sql, table, c)?;
            }
            sql.push(")");
        }
    }
    Ok(())
}

/// One operand; a literal takes the stored form of `partner`, the field it is compared with.
fn operand_sql(
    sql: &mut Sql,
    table: &Table,
    operand: &Operand,
    partner: Option<&str>,
) -> Result<(), StoreError> {
    match operand {
        Operand::Field(f) => {
            let c = *table.column(f)?;
            if c.array || c.kind == Kind::Json {
                return Err(bad(f, "a condition compares no list or JSON value"));
            }
            sql.push(&quote(c.column));
        }
        Operand::Value(v) => match partner {
            Some(f) => {
                let c = *table.column(f)?;
                let b = scalar_bind(sql.engine, f, c.kind, v)?;
                sql.param(b, &c);
            }
            None => {
                let b = match v {
                    Value::Null => Bind::Null,
                    Value::Bool(b) => Bind::Bool(*b),
                    Value::String(s) => Bind::Text(s.clone()),
                    Value::Number(n) => match n.as_i64() {
                        Some(i) => Bind::Int(i),
                        None => Bind::Real(n.as_f64().unwrap_or_default()),
                    },
                    _ => return Err(bad("condition", "a literal is a scalar")),
                };
                sql.raw_param(b);
            }
        },
        Operand::Coalesce(items) => {
            // The arguments of a coalesce share its type, so a literal among them takes the
            // first field's form.
            let own = operand.stored_field().or(partner);
            sql.push("COALESCE(");
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    sql.push(", ");
                }
                operand_sql(sql, table, item, own)?;
            }
            sql.push(")");
        }
    }
    Ok(())
}

/// ` AND "<discriminator>" = <value>` (or ` WHERE ...` when `first`), for a subtype.
fn scope(sql: &mut Sql, table: &Table, first: bool) -> Result<(), StoreError> {
    if let Some((field, value)) = table.discriminator {
        let c = *table.column(field)?;
        sql.push(&format!(" {} {} = ", if first { "WHERE" } else { "AND" }, quote(c.column)));
        sql.param(Bind::Text(value.to_string()), &c);
    }
    Ok(())
}

fn select(engine: Engine, table: &Table) -> Sql {
    let mut sql = Sql::new(engine);
    sql.push(&format!("SELECT {} FROM {}", select_list(engine, table), table_ref(table)));
    sql
}

fn key_where(sql: &mut Sql, table: &Table, key: &Value) -> Result<(), StoreError> {
    let c = *table.key_column()?;
    let b = scalar_bind(sql.engine, c.field, c.kind, key)?;
    sql.push(&format!(" WHERE {} = ", quote(c.column)));
    sql.param(b, &c);
    scope(sql, table, false)
}

fn rows_into<T: DeserializeOwned>(
    table: &Table,
    rows: Vec<Map<String, Value>>,
) -> Result<Vec<T>, StoreError> {
    rows.into_iter()
        .map(|r| serde_json::from_value(Value::Object(r)).map_err(|e| decode_err(table.object, e)))
        .collect()
}

fn body_of<B: Serialize>(table: &Table, body: &B) -> Result<Map<String, Value>, StoreError> {
    match serde_json::to_value(body) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => Err(bad(table.object, "a body is an object")),
        Err(e) => Err(bad(table.object, e.to_string())),
    }
}

/// The row with key `key`, or `None`.
pub async fn get<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    key: impl Serialize,
) -> Result<Option<T>, StoreError> {
    let key = serde_json::to_value(key).map_err(|e| bad(table.object, e.to_string()))?;
    get_value(c, table.reader(), &key).await
}

async fn get_value<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    key: &Value,
) -> Result<Option<T>, StoreError> {
    let mut sql = select(c.engine(), table);
    key_where(&mut sql, table, key)?;
    let rows = c.rows(&sql.text, sql.binds, table.columns).await?;
    Ok(rows_into(table, rows)?.into_iter().next())
}

/// The row with key `key`, or `None`, read to be written in the same transaction: on Postgres
/// under a row lock (`FOR UPDATE`), held until the transaction ends, so a second writer waits
/// for the first. SQLite locks the whole database for a writer, so it reads the row as `get`
/// does.
pub async fn get_for_update<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    key: impl Serialize,
) -> Result<Option<T>, StoreError> {
    let key = serde_json::to_value(key).map_err(|e| bad(table.object, e.to_string()))?;
    let mut sql = select(c.engine(), table);
    key_where(&mut sql, table, &key)?;
    if sql.engine == Engine::Postgres {
        sql.push(" FOR UPDATE");
    }
    let rows = c.rows(&sql.text, sql.binds, table.columns).await?;
    let row = rows_into(table, rows)?.into_iter().next();
    match table.read {
        // Locked through the table; read, with what it derives, through the view.
        Some(read) if row.is_some() => get_value(c, read, &key).await,
        _ => Ok(row),
    }
}

/// The `target` rows related through `through` to the row whose key is `key`, ordered by
/// `target`'s primary key ascending and bounded by `limit` / `offset`. A subtype target answers
/// only its own rows.
pub async fn related<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    target: &Table,
    through: &Through,
    key: impl Serialize,
    limit: Option<u64>,
    offset: Option<u64>,
) -> Result<Vec<T>, StoreError> {
    let key = serde_json::to_value(key).map_err(|e| bad(target.object, e.to_string()))?;
    related_rows(c, target, None, through, &key, limit, offset).await
}

/// [`related`] from a row of `source`, a subtype of a single-table hierarchy: a key that names a
/// row of another subtype relates nothing.
pub async fn related_from<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    target: &Table,
    source: &Table,
    through: &Through,
    key: impl Serialize,
    limit: Option<u64>,
    offset: Option<u64>,
) -> Result<Vec<T>, StoreError> {
    let key = serde_json::to_value(key).map_err(|e| bad(source.object, e.to_string()))?;
    related_rows(c, target, Some(source), through, &key, limit, offset).await
}

async fn related_rows<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    target: &Table,
    source: Option<&Table>,
    through: &Through,
    key: &Value,
    limit: Option<u64>,
    offset: Option<u64>,
) -> Result<Vec<T>, StoreError> {
    if limit == Some(0) {
        return Ok(Vec::new());
    }
    let target = target.reader();
    let engine = c.engine();
    let (s, t) = (&through.source, &through.target);
    let junction = qualified(through.schema, through.name);
    let pk_col = quote(target.key_column()?.column);
    let mut sql = select(engine, target);
    sql.push(&format!(" WHERE {pk_col} IN (SELECT "));
    let param = |sql: &mut Sql| -> Result<(), StoreError> {
        let b = scalar_bind(engine, s.field, s.kind, key)?;
        sql.param(b, s);
        Ok(())
    };
    if through.symmetric {
        // The side of each row that is not the source; a row relating a row to itself is
        // that row.
        sql.push(&format!("CASE WHEN {} = ", quote(s.column)));
        param(&mut sql)?;
        sql.push(&format!(
            " THEN {} ELSE {} END FROM {junction} WHERE {} = ",
            quote(t.column),
            quote(s.column),
            quote(s.column)
        ));
        param(&mut sql)?;
        sql.push(&format!(" OR {} = ", quote(t.column)));
        param(&mut sql)?;
    } else {
        sql.push(&format!("{} FROM {junction} WHERE {} = ", quote(t.column), quote(s.column)));
        param(&mut sql)?;
    }
    sql.push(")");
    if let Some(source) = source {
        sql.push(&format!(" AND EXISTS (SELECT 1 FROM {}", table_ref(source)));
        key_where(&mut sql, source, key)?;
        sql.push(")");
    }
    scope(&mut sql, target, false)?;
    sql.push(&format!(" ORDER BY {pk_col} ASC"));
    page(&mut sql, limit, offset);
    let rows = c.rows(&sql.text, sql.binds, target.columns).await?;
    rows_into(target, rows)
}

/// [`related`] through a composite key: the `target` rows related to the `source` row whose key
/// is `key`, matched on every column of both sides and ordered by `target`'s primary key.
pub async fn related_composite<T: DeserializeOwned, C: Conn + ?Sized>(
    c: &mut C,
    target: &Table,
    source: &Table,
    through: &CompositeThrough,
    key: impl Serialize,
    limit: Option<u64>,
    offset: Option<u64>,
) -> Result<Vec<T>, StoreError> {
    if limit == Some(0) {
        return Ok(Vec::new());
    }
    let key = serde_json::to_value(key).map_err(|e| bad(source.object, e.to_string()))?;
    let (target, source) = (target.reader(), source.reader());
    let holds = |side: &[(&str, &str)], table: &Table, row: &str| -> Result<String, StoreError> {
        let mut all = Vec::new();
        for (junction_column, field) in side {
            let column = quote(table.column(field)?.column);
            all.push(format!("\"__j\".{} = \"{row}\".{column}", quote(junction_column)));
        }
        Ok(all.join(" AND "))
    };
    let pairing = |from: &[(&str, &str)], to: &[(&str, &str)]| -> Result<String, StoreError> {
        Ok(format!("{} AND {}", holds(from, source, "__s")?, holds(to, target, "__t")?))
    };
    let mut matched = pairing(through.source, through.target)?;
    if through.symmetric {
        matched = format!("({matched}) OR ({})", pairing(through.target, through.source)?);
    }
    let mut sql = select(c.engine(), target);
    sql.push(&format!(
        " AS \"__t\" WHERE EXISTS (SELECT 1 FROM {} AS \"__j\", (SELECT * FROM {}",
        qualified(through.schema, through.name),
        table_ref(source)
    ));
    key_where(&mut sql, source, &key)?;
    sql.push(&format!(") AS \"__s\" WHERE {matched})"));
    scope(&mut sql, target, false)?;
    let mut order = Vec::new();
    for field in target.identity {
        order.push(format!("{} ASC", quote(target.column(field)?.column)));
    }
    sql.push(&format!(" ORDER BY {}", order.join(", ")));
    page(&mut sql, limit, offset);
    let rows = c.rows(&sql.text, sql.binds, target.columns).await?;
    rows_into(target, rows)
}

fn page(sql: &mut Sql, limit: Option<u64>, offset: Option<u64>) {
    match (limit, offset) {
        (Some(l), Some(o)) => sql.push(&format!(" LIMIT {l} OFFSET {o}")),
        (Some(l), None) => sql.push(&format!(" LIMIT {l}")),
        (None, Some(o)) => sql.push(&match sql.engine {
            Engine::Postgres => format!(" OFFSET {o}"),
            Engine::Sqlite => format!(" LIMIT -1 OFFSET {o}"),
        }),
        (None, None) => {}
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
    }
    page(&mut sql, query.limit, query.offset);
    let rows = c.rows(&sql.text, sql.binds, table.columns).await?;
    rows_into(table, rows)
}

/// The number of rows a filter selects.
pub async fn count<C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    filter: Option<&Filter>,
) -> Result<u64, StoreError> {
    let table = table.reader();
    let mut sql = Sql::new(c.engine());
    sql.push(&format!("SELECT COUNT(*) FROM {}", table_ref(table)));
    scope(&mut sql, table, true)?;
    if let Some(f) = filter {
        sql.push(if table.discriminator.is_some() { " AND " } else { " WHERE " });
        where_filter(&mut sql, table, f)?;
    }
    let n = c.scalar(&sql.text, sql.binds).await?;
    Ok(u64::try_from(n).unwrap_or(0))
}

/// Inserts the members `body` carries and reads the row back.
pub async fn create<T: DeserializeOwned, B: Serialize, C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    body: &B,
) -> Result<T, StoreError> {
    table.require_writable()?;
    let mut body = body_of(table, body)?;
    if let Some((field, value)) = table.discriminator {
        match body.get(field) {
            None | Some(Value::Null) => {
                body.insert(field.to_string(), Value::String(value.to_string()));
            }
            Some(Value::String(v)) if v == value => {}
            Some(_) => {
                return Err(bad(field, format!("a {} is always `{value}`", table.object)));
            }
        }
    }
    let engine = c.engine();
    let mut sql = Sql::new(engine);
    let mut names = Vec::new();
    let mut values = Sql::new(engine);
    for (field, v) in &body {
        let col = *table.column(field)?;
        names.push(quote(col.column));
        if !values.text.is_empty() {
            values.push(", ");
        }
        let b = bind_of(engine, &col, v)?;
        values.param(b, &col);
    }
    if names.is_empty() {
        sql.push(&format!("INSERT INTO {} DEFAULT VALUES", table_ref(table)));
    } else {
        // The values were numbered from 1, as they are the statement's only binds.
        sql.push(&format!(
            "INSERT INTO {} ({}) VALUES ({})",
            table_ref(table),
            names.join(", "),
            values.text
        ));
        sql.binds = values.binds;
    }
    sql.push(&format!(" RETURNING {}", select_list(engine, table)));
    let rows = c.rows(&sql.text, sql.binds, table.columns).await?;
    let none = || StoreError::Unsupported(format!("{}: the insert returned no row", table.object));
    let row = rows.into_iter().next().ok_or_else(none)?;
    match table.read {
        Some(read) => {
            let key = row.get(table.key_column()?.field).cloned().unwrap_or(Value::Null);
            get_value(c, read, &key).await?.ok_or_else(none)
        }
        None => rows_into(table, vec![row])?.into_iter().next().ok_or_else(none),
    }
}

/// Sets the members `patch` carries on the row with key `key` and reads it back; `None` when
/// there is no such row.
pub async fn update<T: DeserializeOwned, B: Serialize, C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    key: impl Serialize,
    patch: &B,
) -> Result<Option<T>, StoreError> {
    table.require_writable()?;
    let key = serde_json::to_value(key).map_err(|e| bad(table.object, e.to_string()))?;
    let body = body_of(table, patch)?;
    if let Some((field, value)) = table.discriminator {
        if body.get(field).is_some_and(|v| v.as_str() != Some(value)) {
            return Err(bad(field, "the discriminator never changes"));
        }
    }
    if body.is_empty() {
        return get_value(c, table.reader(), &key).await;
    }
    let engine = c.engine();
    let mut sql = Sql::new(engine);
    sql.push(&format!("UPDATE {} SET ", table_ref(table)));
    for (i, (field, v)) in body.iter().enumerate() {
        let col = *table.column(field)?;
        if i > 0 {
            sql.push(", ");
        }
        sql.push(&format!("{} = ", quote(col.column)));
        let b = bind_of(engine, &col, v)?;
        sql.param(b, &col);
    }
    key_where(&mut sql, table, &key)?;
    sql.push(&format!(" RETURNING {}", select_list(engine, table)));
    let rows = c.rows(&sql.text, sql.binds, table.columns).await?;
    match table.read {
        Some(read) if !rows.is_empty() => get_value(c, read, &key).await,
        _ => Ok(rows_into(table, rows)?.into_iter().next()),
    }
}

/// Deletes the row with key `key`; `false` when there was none.
pub async fn delete<C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    key: impl Serialize,
) -> Result<bool, StoreError> {
    table.require_writable()?;
    let key = serde_json::to_value(key).map_err(|e| bad(table.object, e.to_string()))?;
    let mut sql = Sql::new(c.engine());
    sql.push(&format!("DELETE FROM {}", table_ref(table)));
    key_where(&mut sql, table, &key)?;
    Ok(c.execute(&sql.text, sql.binds).await? > 0)
}

/// The guarded update of a lifecycle (ADR-0066 §6 step 5): sets `state` to `to` on the row
/// with key `key` only while its state is one of `from` and `condition` (a transition's
/// `@condition`, when it has one) holds, in one statement. `false` when no row matched: the
/// row is gone, its condition fails, or another writer moved it first. The caller re-reads to
/// tell which.
pub async fn transition<S: Serialize, C: Conn + ?Sized>(
    c: &mut C,
    table: &Table,
    key: impl Serialize,
    state: &str,
    from: &[S],
    to: &S,
    condition: Option<&Condition>,
) -> Result<bool, StoreError> {
    table.require_writable()?;
    let key = serde_json::to_value(key).map_err(|e| bad(table.object, e.to_string()))?;
    let value = |s: &S| serde_json::to_value(s).map_err(|e| bad(state, e.to_string()));
    let col = *table.column(state)?;
    let engine = c.engine();
    let mut sql = Sql::new(engine);
    sql.push(&format!("UPDATE {} SET {} = ", table_ref(table), quote(col.column)));
    sql.param(scalar_bind(engine, state, col.kind, &value(to)?)?, &col);
    key_where(&mut sql, table, &key)?;
    if from.is_empty() {
        return Ok(false);
    }
    sql.push(&format!(" AND {} IN (", quote(col.column)));
    for (i, f) in from.iter().enumerate() {
        if i > 0 {
            sql.push(", ");
        }
        sql.param(scalar_bind(engine, state, col.kind, &value(f)?)?, &col);
    }
    sql.push(")");
    if let Some(cond) = condition {
        sql.push(" AND ");
        where_condition(&mut sql, table, cond)?;
    }
    Ok(c.execute(&sql.text, sql.binds).await? == 1)
}
