import type { SqlType } from "./sql-type.js";
import type { RowsRecords } from "./rows/types.js";

// ---------------------------------------------------------------------------
// Snapshot descriptors — same shape for expected (from metadata) and actual
// (from introspection). diff() compares two SchemaSnapshots symmetrically.
// ---------------------------------------------------------------------------

export interface SchemaSnapshot {
  tables: TableDescriptor[];
  /** Always empty in v0.1; populated by introspect for v0.3 future-proofing. */
  views: ViewDescriptor[];
  /**
   * Dialect-specific metadata captured at introspect time. Used by emit
   * (e.g., SQLite version → choose native ALTER vs recreate-and-copy fallback).
   */
  meta?: SnapshotMeta;
  /**
   * The fixed rows the last migration loaded, by entity. Only the committed snapshot has them:
   * a row that was in a file and is now in neither of its lists is found by this record.
   */
  rows?: RowsRecords;
}

export interface SnapshotMeta {
  sqliteVersion?: string;            // e.g., "3.44.2"; only set for SQLite snapshots
  /**
   * Set by `parseSnapshot` on a snapshot written before formatVersion 4, which did not record
   * comments or a GENERATED identity read off the database: there, an absent one is unknown
   * rather than none, so the shadow comparison leaves both out. Never written to a file.
   */
  identityAndCommentsUnknown?: true;
}

export interface TableDescriptor {
  name: string;                      // resolved db name (snake_case, plural)
  /**
   * DB schema this table lives in. Undefined for SQLite (no schema concept).
   * For Postgres, undefined is normalized to "public" at SnapshotMeta boundaries;
   * the diff and emit layers treat undefined === "public" as equivalent.
   */
  schema?: string;
  columns: ColumnDescriptor[];
  indexes: IndexDescriptor[];
  foreignKeys: FkDescriptor[];
  checks: CheckDescriptor[];
  primaryKey: string[];              // column names; [] if none
  /**
   * The primary-key constraint's name, when the project's schema conventions name it
   * something other than `<table>_pkey` (absent = `<table>_pkey`, which keeps every
   * existing snapshot byte-identical). Rendered at create; on Postgres the diff compares it
   * and renames a live key whose name differs (`rename-constraints`).
   */
  primaryKeyName?: string;
  /**
   * Human-readable description threaded from entity `@description`.
   * Postgres: emitted as `COMMENT ON TABLE … IS '…';` after CREATE TABLE.
   * SQLite: silently ignored (no native COMMENT support).
   * Introspect side: Postgres reads it back (`obj_description`); compared only on the
   * shadow path, where both sides are a catalog (`change-comment`).
   */
  description?: string;
  /**
   * The object this table is declared by, `pkg::Object` (format 5). Written to a snapshot, so
   * that a table whose name changed while its object did not is seen as renamed. Absent on an
   * introspected table and in a snapshot older than format 5: unknown.
   */
  origin?: string;
  /** EXPECTED-ONLY, never written: what `@renamedFrom` says this table was called. */
  oldNames?: OldNames;
}

/** One name a table, column or view may still have in a database that was not migrated yet. */
export interface OldNameCandidate {
  /** The `@renamedFrom` key it was written under: `name`, `table`, `column` or `view`. */
  key: string;
  /** The old name as written, for messages. */
  text: string;
  /** The model item that carries the attribute: `pkg::Object` or `pkg::Object.member`. */
  item: string;
  /** Under `name`: the recorded origins this old name stands for. */
  origins?: readonly string[];
  /** The schema it names. Absent under `name`: the item's own. */
  schema?: string;
  /** The table or view. Absent on a column's `name`. */
  table?: string;
  /** The column. Under `name` this is what the naming rule called it. */
  column?: string;
}

/** What the model says about the old names of one table, column or view. */
export interface OldNames {
  candidates: readonly OldNameCandidate[];
  /** Recorded origins that mean this same item: its present name, under each name its object had. */
  origins: readonly string[];
}

export interface ColumnDescriptor {
  name: string;
  sqlType: SqlType;
  nullable: boolean;
  /**
   * Postgres `udt_name` as introspected (`text`, `varchar`, `bpchar`, `citext`, …). Set by
   * the Postgres introspector only; absent on the expected side and on SQLite. `sqlType`
   * folds every unrecognised type into `text`, so this is the only place citext survives.
   */
  udtName?: string;
  default?: ColumnDefault;
  identity?: "increment" | "uuid";
  /**
   * The sequence an `increment` identity draws from, as the MODEL declares it: only what the
   * identity.primary declares (`@sequenceStart` → `start`, `@sequenceName` → `name`). The only
   * sequence fact the emitter renders and a snapshot records, and the only one compared, so an
   * undeclared start or name never produces a change or a different byte of SQL.
   */
  sequence?: { name?: string; start?: number };
  /**
   * Postgres introspection only: the sequence the live column actually owns (`pg_depend`), its
   * schema, name and start (`pg_sequence`). Read by the diff to compare against `sequence` and
   * to address an `alter-sequence`; never emitted, never written to a snapshot, so it changes
   * nothing for a model that declares no sequence.
   */
  liveSequence?: { schema?: string; name: string; start: number };
  /**
   * Human-readable description threaded from field `@description`.
   * Postgres: emitted as `COMMENT ON COLUMN … IS '…';` after CREATE TABLE or ADD COLUMN.
   * SQLite: silently ignored (no native COMMENT support).
   * Introspect side: Postgres reads it back (`col_description`); compared only on the
   * shadow path, where both sides are a catalog (`change-comment`).
   */
  description?: string;
  /**
   * The field this column holds, `pkg::Object.field` or `pkg::Object.field.member` (format 5).
   * Same rules as `TableDescriptor.origin`.
   */
  origin?: string;
  /** EXPECTED-ONLY, never written: what `@renamedFrom` says this column was called. */
  oldNames?: OldNames;
}

export interface ColumnDefault {
  kind: "literal" | "expr";
  value: string;
}

export interface IndexDescriptor {
  name: string;
  columns: string[];
  unique: boolean;
  /**
   * Per-column sort direction, positional to `columns`. Omitted (or "asc") = the
   * default ascending order, which Postgres does not render in an index def. A
   * "desc" entry emits `<col> DESC` and is compared against the introspected
   * `pg_index.indoption` DESC bit. Absent ⇒ all-ascending.
   */
  orders?: ("asc" | "desc")[];
  /**
   * Partial-index predicate (raw SQL, e.g. `delivered_at IS NULL`). Emitted as a
   * trailing `WHERE (<predicate>)`; compared against the introspected
   * `pg_get_expr(indpred, …)` after expression normalization. Absent ⇒ full index.
   */
  where?: string;
  /**
   * Raw key EXPRESSION for a functional/expression index (e.g. `lower((email)::text)`).
   * When present, the index key is this expression and `columns` is empty —
   * emitted as `(<expr>)` and compared against the introspected `pg_get_indexdef`
   * key after normalization.
   */
  expr?: string;
  /**
   * Index access method (`gin`, `gist`, `hash`, …). Absent / `btree` is the
   * default and not rendered. Emitted as `USING <method>` before the key list.
   */
  using?: string;
  /**
   * INTROSPECTION-ONLY, Postgres. Set when the LIVE index is owned by a table
   * constraint (`pg_constraint.conindid`), i.e. it was created as a side effect of
   * `UNIQUE` / `PRIMARY KEY` / `EXCLUDE` rather than by `CREATE INDEX`. Postgres
   * refuses `DROP INDEX` on such an index ("cannot drop index X because constraint
   * X on table Y requires it"), so the emitter must drop the CONSTRAINT instead.
   *
   * Never authored in metadata. On the expected side it is set only by the project's
   * schema conventions (`uniqueKeyKind`), so the emitter creates the key as a UNIQUE
   * constraint (EF Core's alternate keys are constraints). It is deliberately NOT
   * compared by `indexEquals`: a unique index and a unique constraint over the same
   * columns are the same model-level thing, so an existing database never churns.
   *
   * This matters far beyond an edge case: Drizzle's `unique()` produces constraints,
   * so every adopter migrating from a Drizzle-managed schema has constraint-backed
   * unique indexes (#285).
   */
  constraint?: "unique" | "primary" | "exclude";
  /**
   * EXPECTED-ONLY. Set when the schema conventions want this unique key as a plain index
   * (`uniqueKeyKind` answers `index`), so a live UNIQUE constraint over it is converted. Absent,
   * a live key of either kind satisfies the model.
   */
  plainIndex?: true;
  /**
   * EXPECTED-ONLY. Set on a TPH subtype unique index whose `where` predicate carries a
   * generated discriminator filter. Never written to a snapshot; used by `diff()` to tell a
   * generated discriminator-value-list update from any other predicate edit.
   */
  subtypeFilter?: {
    column: string;
    values: readonly string[];
    userWhere?: string;
  };
}

export interface CheckDescriptor {
  /** Constraint name, e.g. `<table>_<column>_chk`. Diff/identity key. */
  name: string;
  /** The boolean SQL expression, e.g. `status IN ('OPEN','CLOSED')`. */
  expression: string;
}

/** An object renamed in place: `from` is the live name, `to` the declared one. */
export interface NameChange { from: string; to: string; }

export interface FkDescriptor {
  name: string;
  columns: string[];
  refTable: string;
  refColumns: string[];
  onDelete?: FkAction;
  onUpdate?: FkAction;
}

export type FkAction = "cascade" | "set-null" | "restrict" | "no-action";

/** A relation that depends on a view — i.e. what a `DROP ... CASCADE` would destroy. */
export interface DependentRelation {
  schema: string;
  name: string;
  /** 'v' = view, 'm' = materialized view. */
  relkind: "v" | "m";
  /**
   * True when this dependent is a view MetaObjects manages (it carries our
   * fingerprint). A managed dependent that the same migration recreates is
   * harmless; an UNMANAGED one is somebody else's object and a CASCADE destroys
   * it irrecoverably.
   */
  managed: boolean;
}

export interface ViewDescriptor {
  name: string;
  /** Same semantics as TableDescriptor.schema. */
  schema?: string;
  /**
   * View definition SQL.
   *
   * On the EXPECTED side (`buildExpectedSchema` / `buildExpectedViews`) this is
   * the view body — the SELECT clause through the FROM/WHERE/GROUP-BY tail. It is
   * the input to `viewFingerprint()`.
   *
   * On the ACTUAL side (`introspect`) this is whatever the DB catalog stores.
   * Its role is DIALECT-DEPENDENT, and this is load-bearing:
   *
   *   - SQLite/D1 store `sqlite_master.sql` VERBATIM — the exact text we wrote —
   *     so there the body is a sound basis for comparison (`viewSqlEquals`).
   *
   *   - Postgres does NOT store view SQL. It stores the parse tree, and
   *     `pg_get_viewdef()` DEPARSES it back into Postgres's own canonical style
   *     (lowercased functions, `LEFT OUTER JOIN` → `LEFT JOIN`, parenthesized FROM
   *     items and ON predicates, dropped redundant aliases). It can never equal
   *     what we emitted, so on Postgres the body is NOT used for comparison —
   *     `fingerprint` is. The deparsed body is still carried, as the RESTORE
   *     payload for a down migration (it is valid SQL that reproduces the view).
   */
  sql?: string;
  /**
   * Content hash of the generated body — `metaobjects:v1:sha256:<hex>` — stamped
   * into the view's `COMMENT ON VIEW` at emit time and read back at introspect
   * time. This, not the body text, is how Postgres decides whether a view is
   * up to date (see view-fingerprint.ts).
   *
   * Absent on the actual side means the view carries NO MetaObjects stamp: either
   * it is hand-written, or it predates fingerprinting. The two are
   * indistinguishable on Postgres, so the diff fails CLOSED and blocks pending
   * `allow.adoptView`.
   */
  fingerprint?: string;
  /**
   * Relations that depend on this view (transitively). Populated on the ACTUAL
   * side by introspection. A `DROP VIEW` with dependents needs CASCADE, which
   * destroys every one of them — including views owned by other applications.
   */
  dependents?: readonly DependentRelation[];
  /**
   * Physical tables this view reads (base + joined tables). Populated on the
   * EXPECTED side only (the view producer knows the join graph; introspection
   * does not resolve it). The diff uses it to drop + recreate the view around a
   * column-altering change to one of its source tables — postgres blocks ALTER on
   * a column a view depends on, and sqlite's recreate-and-copy rebuilds the table.
   */
  dependsOn?: readonly string[];
  /**
   * The body is author-written SQL (`@sql`), not derived from the model, so it may read
   * tables `dependsOn` does not list (ADR-0043). EXPECTED side only, and read only while a
   * plan is made against a live database: `serializeSnapshot` never writes it.
   */
  opaque?: true;
  /** EXPECTED-ONLY, never written: what `@renamedFrom` says this view was called. */
  oldNames?: OldNames;
}

// ---------------------------------------------------------------------------
// Change union — produced by diff(), consumed by emit().
// ---------------------------------------------------------------------------

/**
 * Every variant with a `table: string` (or `table: TableDescriptor`) field also
 * carries an optional `schema?: string`. For the descriptor-bearing variants
 * (create-table, drop-table source is just a name) the schema is redundant with
 * `table.schema` but kept in parallel so the emit layer has a single, uniform
 * place to read schema regardless of variant.
 *
 * For Postgres, undefined is treated as equivalent to "public" by both diff
 * (table identity normalization) and emit (qualified-name suppression).
 * SQLite has no schema concept; the field is always undefined there.
 */
export type Change =
  | { kind: "create-table"; table: TableDescriptor; schema?: string; status: ChangeStatus }
  | { kind: "drop-table"; table: string; schema?: string; restore?: TableDescriptor; status: ChangeStatus }
  | {
      kind: "rename-table"; from: string; to: string; schema?: string;
      /**
       * The schema the table is in now, when the rename also moves it to another one
       * (`schema` is where it ends up). Always spelled out, `public` included; absent when the
       * table stays in its schema. Postgres only. Read it through `renameSource`.
       */
      fromSchema?: string;
      /**
       * Constraints (FK / CHECK / constraint-backed index) the renamed table carries whose
       * NAME changes with it — typically the table-derived `<table>_<col>_fk` / `_chk`.
       * `ALTER TABLE … RENAME TO` keeps the constraint, so it is renamed, never re-created.
       * Postgres only; the diff never produces it for sqlite/d1.
       */
      constraintRenames?: NameChange[];
      /** Plain indexes the renamed table carries whose name changes with it. Postgres only. */
      indexRenames?: NameChange[];
      status: ChangeStatus;
    }
  | {
      kind: "rename-constraints"; table: string; schema?: string;
      /**
       * Constraints (FK / CHECK / constraint-backed index) on a table that is NOT renamed,
       * whose definition is unchanged and whose name differs — e.g. after the project's
       * schema conventions changed. Renamed in place, never dropped and re-created.
       * Postgres only; sqlite/d1 cannot rename a constraint and keep the drop+add.
       */
      constraintRenames?: NameChange[];
      /** Plain indexes on that table whose definition is unchanged and whose name differs. Postgres only. */
      indexRenames?: NameChange[];
      /**
       * Plain unique indexes the schema conventions now want as UNIQUE constraints, with the
       * same name and definition. Promoted in place (`ADD CONSTRAINT … UNIQUE USING INDEX`), so
       * a foreign key that relies on the index keeps it. Postgres only.
       */
      uniquePromotions?: IndexDescriptor[];
      status: ChangeStatus;
    }
  | { kind: "add-column"; table: string; schema?: string; column: ColumnDescriptor; status: ChangeStatus }
  | {
      kind: "drop-column"; table: string; schema?: string; column: string; restore?: ColumnDescriptor; status: ChangeStatus;
      /**
       * Live views this tool does not own (declared `@unmanaged`, or outside the scoped
       * schemas) whose recorded body names the dropped column. The drop fails at apply
       * while they stand, so it is blocked pending `allow.dropColumnReadByView`.
       */
      readBy?: readonly string[];
    }
  | {
      kind: "rename-column"; table: string; schema?: string; from: string; to: string;
      /**
       * Constraints named after the renamed column (the derived `<table>_<col>_chk` /
       * `_fk`) whose NAME follows it. `ALTER TABLE … RENAME COLUMN` keeps the constraint
       * and rewrites its body, so the name is renamed, never re-created. Postgres only;
       * sqlite/d1 carry them through the table rebuild instead (see `carriedByRename`).
       */
      constraintRenames?: NameChange[];
      /** Plain indexes named after the renamed column whose name follows it. Postgres only. */
      indexRenames?: NameChange[];
      status: ChangeStatus;
    }
  | { kind: "change-column-type"; table: string; schema?: string; column: string;
      from: SqlType; to: SqlType;
      /** The column's live default and the default it should end with, when either exists.
       *  Postgres converts a default with an ASSIGNMENT cast, never through USING, so a type
       *  change that needs USING must drop the default first and set it after, which the
       *  emitter can only do knowing both. A type change CARRIES its column's default change
       *  rather than sitting beside a separate `change-column-default`, whose down would run
       *  first and set the old default on a column still holding the new type. */
      fromDefault?: ColumnDefault; toDefault?: ColumnDefault;
      status: ChangeStatus }
  | { kind: "change-column-nullable"; table: string; schema?: string; column: string;
      from: boolean; to: boolean; status: ChangeStatus }
  | { kind: "change-column-default"; table: string; schema?: string; column: string;
      from?: ColumnDefault; to?: ColumnDefault; status: ChangeStatus }
  /** Postgres, shadow path only: an `increment` identity (`GENERATED BY DEFAULT AS IDENTITY`) added or dropped. */
  | { kind: "change-column-identity"; table: string; schema?: string; column: string;
      from?: "increment"; to?: "increment";
      /** The model's declared sequence for an identity being ADDED (rendered as its options). */
      sequence?: { name?: string; start?: number };
      status: ChangeStatus }
  /**
   * Postgres: an increment identity's sequence whose declared start or name differs from the
   * live one, altered in place (`ALTER SEQUENCE … START WITH` / `RENAME TO`). `sequence` is the
   * live name the change addresses; each pair is set only when it differs.
   */
  | { kind: "alter-sequence"; table: string; schema?: string; column: string; sequence: string;
      sequenceSchema?: string; fromStart?: number; toStart?: number; toName?: string; status: ChangeStatus }
  /**
   * Postgres, shadow path only: a table comment (no `column`) or column comment set, changed or
   * cleared. Clearing one the model does not declare is gated behind `allow.dropComment`.
   */
  | { kind: "change-comment"; table: string; schema?: string; column?: string;
      from?: string; to?: string; status: ChangeStatus }
  | {
      kind: "add-index"; table: string; schema?: string; index: IndexDescriptor;
      /** Carried through a `rename-column` — see `drop-check`'s `carriedByRename`. */
      carriedByRename?: true;
      status: ChangeStatus;
    }
  | {
      kind: "drop-index"; table: string; schema?: string; index: string; restore?: IndexDescriptor;
      /** Carried through a `rename-column` — see `drop-check`'s `carriedByRename`. */
      carriedByRename?: true;
      /**
       * Paired with an `add-index` of the same name on the same table where the ONLY
       * difference is the generated discriminator value list of a TPH subtype unique key
       * (for example, a new concrete descendant subtype was added). Not gated on `allow.dropIndex`.
       */
      subtypeFilterUpdate?: true;
      status: ChangeStatus;
    }
  | { kind: "add-fk"; table: string; schema?: string; fk: FkDescriptor; status: ChangeStatus }
  | {
      kind: "drop-fk"; table: string; schema?: string; fk: string; restore?: FkDescriptor;
      /** Carried through a `rename-column` — see `drop-check`'s `carriedByRename`. */
      carriedByRename?: true;
      status: ChangeStatus;
    }
  | {
      kind: "add-check"; table: string; schema?: string; check: CheckDescriptor;
      /** Carried through a `rename-column` — see `drop-check`'s `carriedByRename`. */
      carriedByRename?: true;
      /** Re-spelled for older SQLite — see `drop-check`'s `respelled`. */
      respelled?: true;
      status: ChangeStatus;
    }
  | {
      kind: "drop-check"; table: string; schema?: string; check: string; restore?: CheckDescriptor;
      /**
       * This change is one half of a constraint that a `rename-column` in the same table
       * CARRIES — the same rule over the same data, rewritten for the column's new name.
       * Nothing is lost, so the drop is not gated and the add raises no data hazard. Set on
       * sqlite/d1 only, where the pair rebuilds the table; Postgres folds the pair into the
       * rename-column's `constraintRenames` instead.
       */
      carriedByRename?: true;
      /**
       * One half of a CHECK re-spelled for older SQLite (see `checkExprRespelledNullSafe`):
       * the same rule over the same data, so the drop is not gated and the add raises no
       * data hazard. sqlite/d1 only.
       */
      respelled?: true;
      status: ChangeStatus;
    }
  | {
      kind: "create-view";
      view: ViewDescriptor;
      schema?: string;
      status: ChangeStatus;
      /** Why the view is (re)created — see {@link ViewChangeReason}. */
      reason?: ViewChangeReason;
    }
  | {
      kind: "drop-view";
      view: string;
      schema?: string;
      status: ChangeStatus;
      /** Why the view is dropped — see {@link ViewChangeReason}. */
      reason?: ViewChangeReason;
      /** The view as it exists in the DB — lets the down migration recreate it. */
      restore?: ViewDescriptor;
      /**
       * Relations a CASCADE would destroy. EXTERNAL dependents only: a managed view
       * this same migration recreates is filtered out (it comes back). Non-empty ⇒
       * a plain DROP VIEW would fail at apply, and CASCADE would destroy objects we
       * do not manage — so this is blocked pending `allow.dropViewCascade`.
       */
      dependents?: readonly DependentRelation[];
      /**
       * The view that takes this one's place: the model says it was renamed. A view holds no
       * rows, so replacing it needs no `allow.dropView`.
       */
      replacedBy?: string;
      /**
       * This drop is the drop half of adopting an UNMANAGED view (no fingerprint)
       * whose shape changed too much for a legal `CREATE OR REPLACE` (#239). It is
       * paired with a `create-view`, so the recreate-pair rule would normally
       * auto-allow it — but clobbering (possibly hand-written) SQL still needs
       * explicit consent, so status.ts gates it on `allow.adoptView`, exactly like
       * the `replace-view` adopt path.
       */
      unmanagedActual?: boolean;
    }
  | {
      kind: "replace-view";
      view: ViewDescriptor;
      schema?: string;
      status: ChangeStatus;
      /** Why the view is replaced — see {@link ViewChangeReason}. */
      reason?: ViewChangeReason;
      /** The view as it exists in the DB — lets the down migration restore the old body. */
      restore?: ViewDescriptor;
      /**
       * The DB view carries no MetaObjects fingerprint — hand-written, or created
       * before fingerprinting existed. We cannot tell which (Postgres deparses away
       * the text evidence), and overwriting a hand-written view destroys SQL no down
       * migration can recover. Blocked pending `allow.adoptView`.
       */
      unmanagedActual?: boolean;
      /**
       * Postgres: the plan-time probe showed the live view's columns are a prefix of this
       * view's, so `CREATE OR REPLACE VIEW` is legal (see view-replace.ts). `restorable` is
       * true when the two column lists are the same, so the down migration can replace in
       * place as well. The Postgres emitter writes `CREATE OR REPLACE VIEW` only for a
       * change that carries this; any other replace is written as DROP + CREATE.
       */
      proven?: { restorable: boolean };
    };

export type ChangeKind = Change["kind"];

/**
 * Why `diff` planned a view change, so a report can say what differs instead of printing a
 * bare drop/create pair.
 *
 * The distinction that matters most is `unchanged`. A migration that alters a table drops
 * and recreates every view reading it — Postgres refuses to ALTER a column a view reads,
 * and SQLite/D1 rebuild the table, which strands the view (#243) — so the migration SQL
 * needs the pair even when the view's definition already matches the metadata. Such a pair
 * is not drift, and `meta verify --db` must not report it as drift (`isViewRecreateOnly`).
 *
 * `diff` sets a reason on every view change it plans. It is optional so a hand-built
 * `Change` stays valid; a change without one is reported as drift, with no detail.
 */
export type ViewChangeReason =
  /** Declared by the metadata, absent from the database. */
  | { kind: "missing" }
  /** In the database, declared by no metadata object. */
  | { kind: "undeclared" }
  /**
   * The definition differs from the metadata's. `compared` names what was compared: the
   * normalized body TEXT on SQLite/D1, which store view SQL verbatim, or the FINGERPRINT
   * stamped into the view's comment on Postgres, which deparses view SQL so the text can
   * never match. `firstDifference` (text comparisons only) holds each side's normalized
   * text from a little before the first character that differs. `tables` is set when the
   * change became a drop/create pair because the migration also alters those tables.
   * `starExpansion` is set on Postgres when the declared body selects `*` and the two
   * definitions first differ in the select list: Postgres expands `*` when the view is
   * created, so a table that gained columns since may be the cause.
   */
  | {
      kind: "definition";
      compared: "text" | "fingerprint";
      firstDifference?: { expected: string; actual: string };
      starExpansion?: true;
      tables?: readonly string[];
    }
  /**
   * Postgres: the database view carries no MetaObjects fingerprint (hand-written, or created
   * before fingerprinting), so its definition cannot be compared. `tables` as for
   * `definition`.
   */
  | { kind: "unfingerprinted"; tables?: readonly string[] }
  /**
   * The definition matches the metadata. The view is dropped and recreated only because
   * the migration alters `tables`, which it reads.
   */
  | { kind: "unchanged"; tables: readonly string[] };

export interface ChangeStatus {
  state: "allowed" | "blocked";
  blockedReason?: string;
  /** The `AllowOptions` field whose absence blocked the change; granting it lifts THIS block. */
  blockedBy?: keyof AllowOptions;
}

// ---------------------------------------------------------------------------
// diff() options
// ---------------------------------------------------------------------------

export interface AllowOptions {
  dropColumn?: boolean;
  dropTable?: boolean;
  /**
   * The columns that may be dropped, by full database name (`schema.table.column`, `public`
   * when the database has no schemas): permission for these and no others.
   */
  dropColumnNames?: readonly string[];
  /** The tables that may be dropped, by full database name (`schema.table`). */
  dropTableNames?: readonly string[];
  /** Narrowing/lossy types only; widening always allowed regardless of this flag. */
  typeChange?: boolean;
  dropIndex?: boolean;
  dropFk?: boolean;
  dropCheck?: boolean;
  /**
   * Gates a REAL view removal (present in the DB, absent from the model) — like
   * every other drop. The internal drop/create recreate pair the diff emits
   * around a column-altering change to a view's source table is NOT gated (the
   * view is re-created in the same migration).
   */
  dropView?: boolean;
  /**
   * Gates `DROP VIEW ... CASCADE`. A view with dependents cannot be dropped plainly
   * (Postgres refuses), and CASCADE destroys every dependent — including views and
   * materialized views owned by OTHER applications, which this tool does not manage
   * and cannot restore. Strictly ADDITIONAL to `dropView`: `--allow drop-view` alone
   * never cascades, and a plain non-cascading DROP VIEW stays the emitted form
   * whenever there are no dependents, so Postgres itself backstops a stale
   * dependents snapshot rather than silently cascading.
   */
  dropViewCascade?: boolean;
  /**
   * Gates dropping a column that a live view this tool does NOT own still reads (a view
   * declared `@unmanaged`, or one outside the scoped schemas). The tool never rewrites
   * such a view, so the drop fails at apply on Postgres (`cannot drop column … other
   * objects depend on it`) and on SQLite (`error in view … after drop column`). Granting
   * this lets the plan through, for when the view is dealt with first or in the same release.
   */
  dropColumnReadByView?: boolean;
  /**
   * Gates overwriting an existing view that carries NO MetaObjects fingerprint —
   * i.e. taking ownership of it. It is either hand-written or predates
   * fingerprinting, and on Postgres those are indistinguishable. Every environment
   * upgrading from an older toolchain needs exactly one `--allow adopt-view` run to
   * stamp its existing views; after that they are fingerprinted and silent.
   */
  adoptView?: boolean;
  /** Existing data must satisfy NOT NULL; diff cannot verify this. */
  nullableToNotNull?: boolean;
  /**
   * Gates dropping a live Postgres auto-sequence DEFAULT (the `nextval(...)`
   * shape a legacy `serial`/`bigserial` column carries — see
   * pg-identity-default.ts) when the expected side declares NO identity at
   * all, i.e. `@generation` was never set. That silence is genuinely
   * ambiguous: it reads identically whether the author simply never got
   * around to declaring `@generation: increment`, or deliberately dropped it
   * to move the column off auto-increment (e.g. onto app-assigned ULIDs).
   * The diff cannot tell those apart, so it refuses instead of guessing —
   * this flag is how the author confirms the second reading and lets the
   * DROP DEFAULT through. (An expected side that DOES declare
   * `@generation: increment` never reaches this gate at all — diff/index.ts
   * skips the default-diff for a live auto-sequence default entirely.)
   */
  dropIdentityDefault?: boolean;
  /**
   * Permits clearing a live table or column comment the model does not declare
   * (`COMMENT ON … IS NULL`). Somebody else (a DBA, another tool) may have written it, and
   * nothing can restore it once cleared.
   */
  dropComment?: boolean;
  /**
   * Permits dropping an object the COMMITTED SNAPSHOT never contained — i.e. one
   * this toolchain never managed. Without it, such a drop is refused at generation
   * time, because the migration it would write cannot replay against a database
   * where that object never existed (#313). `classify.ts` already states the
   * doctrine: objects present in the DB but not the snapshot "must never be treated
   * as actionable drift or auto-dropped".
   *
   * The ONE field here read by the CLI's generation-time provenance guard rather
   * than by `diff()`'s status pass — `diff` compares metadata against introspection
   * and never sees the snapshot, which is precisely why the doctrine was not
   * enforced where it mattered. It lives in `AllowOptions` anyway so `--allow` keeps
   * ONE token list and ONE grant map (`ALLOW_TOKENS` / `ALLOW_TOKEN_MAP`, pinned
   * together by `cli/test/unit/allow-tokens-pinned.test.ts`): a second parallel
   * validation path for a single token is the exact drift that pin exists to catch.
   */
  dropUnmanaged?: boolean;
}

export interface AmbiguousTableColumnRename {
  from: string;
  to: string;
  /** Full model field name behind `to` (`pkg::Object.field`), when provenance was supplied. */
  modelName?: string;
  /** Set when the column's type/nullability/default/identity also differs. */
  shapeChange?: string;
}

/** Dropped and added names that may be renames, where structure does not settle the pairs. */
export interface RenameChoices {
  dropped: readonly string[];
  added: readonly { name: string; modelName?: string }[];
}

export type AmbiguousChange =
  | {
      kind: "possible-column-rename";
      table: string;
      schema?: string;
      from: { name: string; sqlType: SqlType };
      to: { name: string; sqlType: SqlType };
      /** Full model field name behind `to` (`pkg::Object.field`), when provenance was supplied. */
      modelName?: string;
      /** Set when `from` and `to` also differ in default or identity. */
      shapeChange?: string;
      /** Set when `from` → `to` is only a candidate: the names the author chooses between. */
      choices?: RenameChoices;
    }
  | {
      kind: "possible-table-rename";
      schema?: string;
      from: { name: string; columnCount: number };
      to: { name: string; columnCount: number };
      columnOverlap: number;          // 0..1 fraction
      /** Full model object name behind `to` (`pkg::Object`), when provenance was supplied. */
      modelName?: string;
      /** Column renames that are certain by structure between `from` and `to`. */
      columnRenames?: readonly AmbiguousTableColumnRename[];
      /** Dropped and added columns of the two tables that the author has to pair. */
      unpairedColumns?: RenameChoices;
      /** Set when `from` → `to` is only a candidate: the names the author chooses between. */
      choices?: RenameChoices;
    };

export type AmbiguousResolution = "rename" | "drop+add" | "abort";

export type AmbiguousCallback = (q: AmbiguousChange) => Promise<AmbiguousResolution>;

export interface DiffResult {
  changes: Change[];
  /** Subset of `changes` where status.state === "blocked"; convenience for CLI error messaging. */
  blocked: Change[];
  /**
   * Changes that apply to an empty table and FAIL on a populated one. The diff cannot see
   * rows, so these are reported rather than blocked; the CLI warns, and the Postgres emitter
   * writes the preparation step above the statement. See {@link DataHazard}.
   */
  hazards: DataHazard[];
  /** Postgres: which comparison decided CHECK, index-expression and column-default equality. */
  exprCanonPath?: ExprCanonPath;
  /** Postgres: why no scratch (shadow) database was used, when one was asked for and could not be. */
  shadowUnavailable?: string;
  /** Things that are not drift but deserve a word: see {@link SchemaAdvisory}. Empty when none. */
  advisories: SchemaAdvisory[];
}

/**
 * Not drift, but a better model exists.
 *  - `interval-as-string`: a live Postgres `interval` column the model declares as something
 *    other than a `field.duration` (a `field.string`, the only way to model one before
 *    `field.duration` existed). It is compared as text, so it does not drift; modelling it as
 *    `field.duration` gives the native type and span ordering.
 *  - `sequence-not-applied`: a column created on SQLite or D1 whose primary key declares
 *    `@sequenceStart` or `@sequenceName`. SQLite has no sequence, so neither is applied; the
 *    key counts from 1. Reported when the column is created, not on every run.
 *  - `view-names-renamed-column`: a view this migration (re)creates whose body still names a
 *    column the same migration renames, on a table it reads. The body is written as declared
 *    (an `@sql` view's text is never rewritten), so the CREATE VIEW fails at apply.
 */
export type SchemaAdvisory =
  | { kind: "interval-as-string"; table: string; schema?: string; column: string }
  | { kind: "sequence-not-applied"; table: string; schema?: string; column: string }
  | { kind: "view-names-renamed-column"; table: string; schema?: string; column: string; to: string; view: string }
  /** `@renamedFrom` lists old names, and this database has none of them: `added` is created new. */
  | { kind: "old-name-not-found"; item: string; oldNames: readonly string[]; added: string };

/**
 * Where Postgres's own spelling of an expected expression came from.
 *  - `shadow`: the expected schema applied to a scratch database (shadow-canon.ts).
 *  - `probe`: temp objects in a rolled-back transaction on the target itself (needs write
 *    privileges, and takes brief locks on it).
 *  - `normaliser`: no database was asked; the string comparison decided.
 */
export type ExprCanonPath = "shadow" | "probe" | "normaliser";

/**
 * A change whose apply depends on the data already in the table.
 *
 * - `add-required-column` — `ADD COLUMN … NOT NULL` with no default fails on any existing row.
 * - `set-not-null` — `SET NOT NULL` fails on any row holding NULL.
 * - `add-check` — `ADD CONSTRAINT … CHECK` fails on any row that violates it (an enum
 *   narrowed to fewer values is the common case).
 * - `add-unique-index` — `CREATE UNIQUE INDEX` fails on any existing rows with duplicate keys.
 */
export type DataHazard =
  | { kind: "add-required-column"; table: string; schema?: string; column: string }
  | { kind: "set-not-null"; table: string; schema?: string; column: string }
  | { kind: "add-check"; table: string; schema?: string; check: string; expression: string }
  | {
      kind: "add-unique-index";
      table: string;
      schema?: string;
      index: string;
      columns: string[];
      expr?: string;
      where?: string;
    };

/**
 * A rename the author declares, so the diff resolves the drop+add pair as a rename
 * whatever the rename heuristic would make of the names. CLI: `--rename-table` /
 * `--rename-column`. Both use database table and column names: a column's `table` is
 * the target database table name — the new database name when the table is renamed in
 * the same run. `schema` defaults to the dialect's default.
 *
 * The model's own `@renamedFrom` does the same and stays with it, so a second database is
 * renamed too; where both name the same table or column and differ, the flag wins.
 */
export type DeclaredRename =
  | { kind: "table"; from: string; to: string; schema?: string }
  | { kind: "column"; table: string; from: string; to: string; schema?: string };

// ---------------------------------------------------------------------------
// emit() result
// ---------------------------------------------------------------------------

export interface EmitResult {
  up: string;
  down: string;
  /**
   * Tables rebuilt via the SQLite recreate-and-copy pattern. Empty for
   * postgres (in-place ALTER). The CLI uses this to pre-drop only the
   * views whose source tables are being recreated — SQLite's RENAME re-
   * parses dependent view definitions and errors if any reference the
   * mid-recreate source table.
   */
  recreatedTables: ReadonlySet<string>;
  /**
   * One line per notable thing the emitted SQL does that a reader of the plan should hear
   * about (postgres: each view dropped and recreated, whose grants are carried over). The CLI
   * prints them; absent or empty when there is nothing to say.
   */
  notices?: readonly string[];
}

export const DIALECT_POSTGRES = "postgres";
export const DIALECT_SQLITE = "sqlite";
export const DIALECT_D1 = "d1";
export const DIALECTS = [DIALECT_POSTGRES, DIALECT_SQLITE, DIALECT_D1] as const;
export type Dialect = (typeof DIALECTS)[number];

/** SQLite and D1 (which is SQLite) share one SQL dialect. */
export function isSqliteFamily(dialect: Dialect | undefined): boolean {
  return dialect === DIALECT_SQLITE || dialect === DIALECT_D1;
}

/** Postgres's identifier limit, in bytes (NAMEDATALEN - 1). The server truncates a longer name. */
export const PG_IDENTIFIER_MAX_BYTES = 63;

/**
 * The name Postgres stores for `name`: its first 63 bytes, cut on a character boundary. A name
 * within the limit is returned unchanged.
 */
export function pgStoredIdentifier(name: string): string {
  if (Buffer.byteLength(name, "utf8") <= PG_IDENTIFIER_MAX_BYTES) return name;
  let out = "";
  for (const ch of name) {
    if (Buffer.byteLength(out + ch, "utf8") > PG_IDENTIFIER_MAX_BYTES) break;
    out += ch;
  }
  return out;
}

/** The name `dialect` stores for `name`: whole on SQLite and D1, cut to Postgres's 63 bytes elsewhere. */
export function storedIdentifier(name: string, dialect: Dialect | undefined): string {
  return isSqliteFamily(dialect) ? name : pgStoredIdentifier(name);
}
