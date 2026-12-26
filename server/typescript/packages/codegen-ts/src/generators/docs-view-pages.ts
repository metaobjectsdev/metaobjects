// The agent pages, built from the docs view (docs/features/docs-view.md).
//
// `requirements.toon`, `agent/requirements.md` and the model-only `agent/schema.md` are shared
// Mustache templates every port renders. The view is the one input every port builds the same
// bytes of, so the rows each page starts from are read off the view and nothing else: the
// requirement rows from `requirements`, the node index from each requirement's resolved
// `implementedBy`, and the schema from `storage` plus the members of the nodes it links. A
// port's builders are therefore ports of THIS file, over its own view; the cross-port corpus
// is fixtures/docs-page-conformance/.

import type {
  DocsView,
  DocsViewAttr,
  DocsViewMember,
  DocsViewNode,
  DocsViewTable,
} from "@metaobjectsdev/metadata";
import { compareCodeUnits } from "../code-unit-order.js";
import { GENERATED_HEADER } from "../constants.js";
import type { Provider } from "@metaobjectsdev/render";
import type { AgentSchemaInput } from "./agent-schema-input.js";
import { enumConstantCell } from "./agent-schema-page.js";
import { requirementLedgerKey } from "../requirement-walk.js";
import { frameworkTemplatesProvider } from "../render-engine/framework-provider.js";
import { renderDocPage } from "../render-engine/doc-page.js";
import type { RequirementRow } from "./requirements-view.js";

/** The marker on the first line of every agent page. */
export const AGENT_PAGE_MARKER = `<!-- ${GENERATED_HEADER} — DO NOT EDIT. -->`;

const opt = (s: string): string | undefined => (s === "" ? undefined : s);

// ---- requirements -----------------------------------------------------------------------

/**
 * The requirement rows of the view, in document order. `inLedger` is the collection's ledger
 * predicate: a dependency's requirement the project did not inherit is left out.
 */
export function requirementRowsFromView(view: DocsView, inLedger?: (fqn: string) => boolean): RequirementRow[] {
  return view.requirements
    .filter((r) => inLedger === undefined || inLedger(requirementLedgerKey({ package: r.package, path: r.address })))
    .map((r) => ({
      path: r.address,
      depth: r.depth,
      title: opt(r.title),
      subType: r.subType,
      level: r.level ?? undefined,
      status: opt(r.status),
      disposition: opt(r.disposition),
      trackedBy: r.trackedBy,
      statement: opt(r.statement),
      counterexample: opt(r.counterexample),
      description: opt(r.description),
      implementedBy: r.implementedBy.map((l) => l.ref),
      claimedConcerns: [...new Set(r.implementedBy.filter((l) => l.resolves).map((l) => l.target.kind))],
    }));
}

export interface NodeIndexClaim {
  readonly path: string;
  readonly subType: string;
  readonly level: number | undefined;
  readonly status: string | undefined;
  readonly statement: string | undefined;
}

export interface NodeIndexEntry {
  readonly address: string;
  readonly concern: string;
  readonly claims: NodeIndexClaim[];
}

/** Claimed node → the requirements that claim it, sorted by the node's id. A claim that does
 *  not resolve is left out, as `meta verify` is what reports it. */
export function nodeIndexFromView(view: DocsView, inLedger?: (fqn: string) => boolean): NodeIndexEntry[] {
  const byAddress = new Map<string, NodeIndexEntry>();
  for (const r of view.requirements) {
    if (inLedger !== undefined && !inLedger(requirementLedgerKey({ package: r.package, path: r.address }))) continue;
    for (const link of r.implementedBy) {
      if (!link.resolves) continue;
      let entry = byAddress.get(link.target.id);
      if (entry === undefined) {
        entry = { address: link.target.id, concern: link.target.kind, claims: [] };
        byAddress.set(link.target.id, entry);
      }
      entry.claims.push({
        path: r.address,
        subType: r.subType,
        level: r.level ?? undefined,
        status: opt(r.status),
        statement: opt(r.statement),
      });
    }
  }
  return [...byAddress.values()].sort((a, b) => compareCodeUnits(a.address, b.address));
}

// ---- schema -------------------------------------------------------------------------------

/** One table of the model-only rows layer (`expected/rows/schema.json`). */
export interface SchemaRowsTable {
  name: string;
  schema?: string;
  description?: string;
  primaryKey: string[];
  columns: { name: string; nullable: boolean; identity?: string; description?: string }[];
  foreignKeys: { columns: string[]; refTable: string; refColumns: string[] }[];
}

export interface SchemaRowsLayer {
  tables: SchemaRowsTable[];
  views: { name: string; schema?: string }[];
  declaredBy: Record<string, string>;
}

function storageKey(name: string, schema: string): string {
  return schema === "" ? name : `${schema}.${name}`;
}

/** The rows layer of the schema page, read off the view's storage: the shape
 *  `meta schema --as json` prints, less its physical facts. */
export function schemaRowsFromView(view: DocsView): SchemaRowsLayer {
  const declared: [string, string][] = [];
  const tables = view.storage.tables.map((t) => {
    declared.push([storageKey(t.name, t.schema), t.declaredBy.id]);
    return {
      name: t.name,
      ...(t.schema !== "" && { schema: t.schema }),
      ...(t.description !== "" && { description: t.description }),
      primaryKey: t.primaryKey,
      columns: t.columns.map((c) => ({
        name: c.name,
        nullable: c.nullable,
        ...(c.identity !== "" && { identity: c.identity }),
        ...(c.description !== "" && { description: c.description }),
      })),
      foreignKeys: t.foreignKeys.map((f) => ({ columns: f.columns, refTable: f.refTable, refColumns: f.refColumns })),
    };
  });
  const views = view.storage.views.map((v) => {
    declared.push([storageKey(v.name, v.schema), v.declaredBy.id]);
    return { name: v.name, ...(v.schema !== "" && { schema: v.schema }) };
  });
  declared.sort((a, b) => compareCodeUnits(a[0], b[0]));
  return { tables, views, declaredBy: Object.fromEntries(declared) };
}

/** What `agent/schema.md.mustache` renders. `physical` is false: the model-only page. */
export interface AgentSchemaViewPageData {
  generatedMarker: string;
  physical: false;
  dialect: "";
  hasMigrate: boolean;
  descriptionNudge: boolean;
  hasTables: boolean;
  tables: Record<string, unknown>[];
  hasViews: boolean;
  hasReportView: boolean;
  views: Record<string, unknown>[];
  hasRelationships: boolean;
  relationships: string[];
  hasEnums: boolean;
  /** On the TypeScript page only: the enum rows name their generated constant. */
  hasEnumConstants?: boolean;
  enums: { field: string; members: string; storage: string; constant?: string }[];
  /** Present only when at least one concrete in-scope object declares or inherits `group.views`. */
  hasViewGroups?: boolean;
  viewGroups?: string[];
}

const TYPE_OBJECT = "object";
const TYPE_FIELD = "field";
const TYPE_GROUP = "group";
const TYPE_IDENTITY = "identity";
const TYPE_ORIGIN = "origin";
const TYPE_RELATIONSHIP = "relationship";
const TYPE_VALIDATOR = "validator";
const TYPE_VIEW = "view";
const KIND_REPORT = "object.report";
const SUBTYPE_ENUM = "enum";
const SUBTYPE_PRIMARY = "primary";
const SUBTYPE_PROJECTION = "projection";
const SUBTYPE_VIEWS = "views";
const SUBTYPE_PASSWORD = "password";

/** Every member of every node, by id. */
function membersById(view: DocsView): Map<string, DocsViewMember> {
  const out = new Map<string, DocsViewMember>();
  const visit = (m: DocsViewMember): void => {
    out.set(m.id, m);
    for (const g of m.memberGroups) g.members.forEach(visit);
  };
  for (const n of view.nodes) for (const g of n.memberGroups) g.members.forEach(visit);
  return out;
}

function directMembers(n: DocsViewNode | DocsViewMember, type: string): DocsViewMember[] {
  return n.memberGroups.find((g) => g.type === type)?.members ?? [];
}

function attrValue(attrs: readonly DocsViewAttr[], name: string): unknown {
  return attrs.find((a) => a.name === name)?.value;
}

/** A string attribute as a page prints it: a resolved reference by its link's label (what the
 *  author wrote, relative to the model: `Owner.name`), anything else as its text. */
function attrText(attrs: readonly DocsViewAttr[], name: string): string | undefined {
  const a = attrs.find((x) => x.name === name);
  if (a === undefined || typeof a.value !== "string") return undefined;
  const first = a.values[0];
  const text = first?.link != null && !first.link.unresolved ? first.link.label : a.value;
  return text === "" ? undefined : text;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const cols = (names: readonly string[]): string => (names.length === 0 ? "—" : names.map((c) => `\`${c}\``).join(", "));

function keyCell(table: DocsViewTable, column: string): string {
  const roles: string[] = [];
  if (table.primaryKey.includes(column)) roles.push(table.primaryKey.length > 1 ? "PK (composite)" : "PK");
  const fk = table.foreignKeys.find((f) => f.columns.includes(column));
  if (fk !== undefined) roles.push(`FK → \`${fk.refTable}\``);
  return roles.join(" · ");
}

/** The lineage text of a view column, from its field's `origin.*` member. */
function lineageOf(field: DocsViewMember | undefined): string | undefined {
  const origin = field === undefined ? undefined : directMembers(field, TYPE_ORIGIN)[0];
  if (origin === undefined) return undefined;
  const t = (name: string): string | undefined => attrText(origin.attrs, name);
  switch (origin.subType) {
    case "passthrough":
      return `passthrough from \`${t("from") ?? "?"}\`` + (t("via") === undefined ? "" : ` via \`${t("via")}\``);
    case "aggregate":
      return `\`${t("agg") ?? "?"}\`` + (t("of") === undefined ? "" : ` of \`${t("of")}\``) + (t("via") === undefined ? "" : ` via \`${t("via")}\``);
    case "first":
      return "first" + (t("of") === undefined ? "" : ` \`${t("of")}\``) + (t("via") === undefined ? "" : ` via \`${t("via")}\``) + (t("orderBy") === undefined ? "" : ` ordered by \`${t("orderBy")}\``);
    case "computed":
      return "computed from a declared `@expr`";
    default:
      return `\`origin.${origin.subType}\``;
  }
}

function cardinalityPhrase(cardinality: unknown, through: string | undefined): string {
  if (cardinality === "many") return through !== undefined ? "many-to-many" : "one-to-many";
  if (cardinality === "one") return "many-to-one";
  return "cardinality not declared";
}

function fieldAcceptsSaveFromView(node: DocsViewNode, field: DocsViewMember, mode: "create" | "update"): boolean {
  if (node.subType === SUBTYPE_PROJECTION) return false;
  if (directMembers(field, TYPE_ORIGIN).length > 0) return false;
  const autoSet = attrValue(field.attrs, "autoSet");
  if (autoSet === "onCreate" || autoSet === "onUpdate") return false;
  const mut = attrValue(field.attrs, "mutability");
  if (mut === "readOnly") return false;
  if (mode === "update" && mut === "writeOnce") return false;
  if (attrValue(field.attrs, "formExclude") === true) return false;
  if (attrValue(field.attrs, "secret") === true) return false;
  if (directMembers(field, TYPE_VIEW).some((v) => v.subType === SUBTYPE_PASSWORD)) return false;
  if (mode === "update" && attrValue(node.attrs, "discriminator") === field.name) return false;

  const primary = directMembers(node, TYPE_IDENTITY).find((i) => i.subType === SUBTYPE_PRIMARY);
  if (primary !== undefined) {
    const rawFields = attrValue(primary.attrs, "fields");
    const pkFields = Array.isArray(rawFields)
      ? rawFields.map(String)
      : typeof rawFields === "string"
        ? [rawFields]
        : [];
    if (pkFields.includes(field.name)) {
      const generation = attrValue(primary.attrs, "generation");
      if (generation === "increment" || generation === "uuid") return false;
      if (mode === "update") return false;
    }
  }
  return true;
}

function viewGroupLinesForNode(node: DocsViewNode): string[] {
  const groups = directMembers(node, TYPE_GROUP).filter((g) => g.subType === SUBTYPE_VIEWS);
  if (groups.length === 0) return [];
  const fields = directMembers(node, TYPE_FIELD);
  const fieldMap = new Map(fields.map((f) => [f.name, f]));
  const out: string[] = [];

  for (const g of groups) {
    const raw = attrValue(g.attrs, "views");
    const texts = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
    const entries = texts.map((text) => {
      const dot = text.indexOf(".");
      if (dot === -1) {
        const field = fieldMap.get(text);
        const view = field === undefined ? undefined : directMembers(field, TYPE_VIEW)[0];
        return { text, field, view };
      }
      const fieldName = text.slice(0, dot);
      const viewName = text.slice(dot + 1);
      if (fieldName.length === 0 || viewName.length === 0 || viewName.includes(".")) {
        return { text, field: undefined, view: undefined };
      }
      const field = fieldMap.get(fieldName);
      const view =
        field === undefined ? undefined : directMembers(field, TYPE_VIEW).find((v) => v.name === viewName);
      return { text, field, view };
    });

    const viewsPart = entries.length === 0 ? "none" : entries.map((e) => `\`${e.text}\``).join(", ");
    const parts = [`\`${node.id}.${g.name}\``, `views: ${viewsPart}`];

    if (g.name === "create" || g.name === "update") {
      const mode = g.name;
      const accepted: string[] = [];
      const seen = new Set<string>();
      for (const e of entries) {
        if (e.field === undefined || seen.has(e.field.name)) continue;
        if (fieldAcceptsSaveFromView(node, e.field, mode)) {
          seen.add(e.field.name);
          accepted.push(e.field.name);
        }
      }
      parts.push(`accepts: ${accepted.length === 0 ? "none" : accepted.map((f) => `\`${f}\``).join(", ")}`);
    }

    const validatorItems: string[] = [];
    const seenViews = new Set<string>();
    for (const e of entries) {
      if (e.view === undefined) continue;
      const viewRef =
        e.field !== undefined && e.view.name !== ""
          ? `${e.field.name}.${e.view.name}`
          : e.text;
      if (seenViews.has(viewRef)) continue;
      const validators = directMembers(e.view, TYPE_VALIDATOR);
      if (validators.length === 0) continue;
      seenViews.add(viewRef);
      const vList = validators
        .map((v) => (v.name !== "" ? `\`${v.name}\` \`validator.${v.subType}\`` : `\`validator.${v.subType}\``))
        .join(", ");
      validatorItems.push(`\`${viewRef}\` (${vList})`);
    }
    if (validatorItems.length > 0) {
      parts.push(`view validators: ${validatorItems.join(", ")}`);
    }

    out.push(parts.join(" · "));
  }
  return out;
}

/**
 * The data `agent/schema.md.mustache` renders for the model-only page, built from the view
 * alone. `hasMigrate`: the project chose a `meta migrate` dialect (`migrate.dialect` in
 * `.metaobjects/config.json`). Undefined when the model declares no table and no view: no page.
 * `inScope` keeps only the project's own objects (the run's `ctx.select`; undefined keeps every
 * object): a dependency's object is not the project's schema. `enumConstants` adds the enum
 * table's constant column, which only the TypeScript page carries.
 */
export function agentSchemaPageDataFromView(
  view: DocsView,
  hasMigrate: boolean,
  inScope?: (fqn: string) => boolean,
  enumConstants?: ReadonlyMap<string, string>,
): AgentSchemaViewPageData | undefined {
  const scoped = (id: string): boolean => inScope === undefined || inScope(id);
  const tables = view.storage.tables.filter((t) => scoped(t.declaredBy.id));
  const views = view.storage.views.filter((v) => scoped(v.declaredBy.id));
  if (tables.length === 0 && views.length === 0) return undefined;
  const members = membersById(view);
  const byOrder = [...view.nodes].sort((a, b) => a.order - b.order);

  const tableData = tables.map((t) => {
    const k = storageKey(t.name, t.schema);
    const described = t.columns.filter((c) => c.description !== "");
    const fks = t.foreignKeys.map((f) => `${cols(f.columns)} → \`${f.refTable}\`(${cols(f.refColumns)})`);
    const fieldName = (id: string): string => members.get(id)?.name ?? "";
    return {
      heading: `\`${k}\``,
      tableDeclaredBy: t.declaredBy.id,
      ...(t.description !== "" && { tableDescription: oneLine(t.description) }),
      columns: t.columns.map((c) => ({
        name: c.name,
        fieldCell: c.field === null ? "" : `\`${fieldName(c.field.id)}\``,
        declaredCell: c.field === null ? "" : `\`${c.field.kind}\``,
        sqlTypeCell: "",
        nullCell: c.nullable ? "yes" : "no",
        defaultCell: "",
        keyCell: keyCell(t, c.name),
      })),
      hasDescribed: described.length > 0,
      described: described.map((c) => ({ name: c.name, text: oneLine(c.description) })),
      hasIndexes: false,
      indexes: [],
      hasForeignKeys: fks.length > 0,
      foreignKeys: fks,
      hasChecks: false,
      checks: [],
    };
  });

  const viewData = views.map((v) => {
    const lineage = v.columns.flatMap((c) => {
      const text = lineageOf(c.field === null ? undefined : members.get(c.field.id));
      return text === undefined ? [] : [{ column: c.name, text }];
    });
    return {
      heading: `\`${storageKey(v.name, v.schema)}\``,
      viewDeclaredBy: v.declaredBy.id,
      hasLineage: lineage.length > 0,
      lineage,
    };
  });

  // Every relationship as written, in declaration order of its object.
  const relationships: string[] = [];
  for (const n of byOrder) {
    if (n.type !== TYPE_OBJECT || !scoped(n.id)) continue;
    for (const rel of directMembers(n, TYPE_RELATIONSHIP)) {
      const through = attrText(rel.attrs, "through");
      const onDelete = attrText(rel.attrs, "onDelete");
      const parts = [`\`${n.id}.${rel.name}\``, `\`${rel.subType}\``];
      parts.push(`${cardinalityPhrase(attrValue(rel.attrs, "cardinality"), through)} → \`${attrText(rel.attrs, "objectRef") ?? "?"}\``);
      if (through !== undefined) parts.push(`through \`${through}\``);
      if (onDelete !== undefined) parts.push(`on delete \`${onDelete}\``);
      relationships.push(parts.join(" · "));
    }
  }

  // Every enum field of a table-backed object, in declaration order of its object.
  const tableBacked = new Set(tables.flatMap((t) => t.objects.map((o) => o.id)));
  const enums: AgentSchemaViewPageData["enums"] = [];
  for (const n of byOrder) {
    if (!tableBacked.has(n.id)) continue;
    for (const f of directMembers(n, TYPE_FIELD)) {
      if (f.subType !== SUBTYPE_ENUM) continue;
      const values = attrValue(f.attrs, "values");
      const list = Array.isArray(values) ? values.map(String) : [];
      if (list.length === 0) continue;
      const intMap = attrValue(f.attrs, "intValueMap");
      const storage =
        typeof intMap === "object" && intMap !== null && !Array.isArray(intMap)
          ? `int-backed (${list.map((m) => `${m}=${String((intMap as Record<string, unknown>)[m])}`).join(", ")})`
          : "string-backed";
      const field = `${n.id}.${f.name}`;
      enums.push({
        field,
        members: list.map((m) => `\`${m}\``).join(", "),
        storage,
        ...enumConstantCell(enumConstants, field),
      });
    }
  }

  const viewGroups: string[] = [];
  for (const n of byOrder) {
    if (n.type !== TYPE_OBJECT || n.abstract || !scoped(n.id)) continue;
    viewGroups.push(...viewGroupLinesForNode(n));
  }

  const anyDescription = tables.some((t) => t.description !== "" || t.columns.some((c) => c.description !== ""));
  return {
    generatedMarker: AGENT_PAGE_MARKER,
    physical: false,
    dialect: "",
    hasMigrate,
    descriptionNudge: !anyDescription && tables.length > 0,
    hasTables: tableData.length > 0,
    tables: tableData,
    hasViews: viewData.length > 0,
    hasReportView: views.some((v) => v.objects.some((o) => o.kind === KIND_REPORT)),
    views: viewData,
    hasRelationships: relationships.length > 0,
    relationships,
    hasEnums: enums.length > 0,
    ...(enumConstants !== undefined && { hasEnumConstants: true }),
    enums,
    ...(viewGroups.length > 0 && { hasViewGroups: true, viewGroups }),
  };
}

/** The model-only `agent/schema.md`, rendered from the view; "" when the model declares no
 *  table and no view. The page ends with exactly one line break. */
export function renderAgentSchemaPageFromView(
  view: DocsView,
  hasMigrate: boolean,
  provider?: Provider,
  inScope?: (fqn: string) => boolean,
  enumConstants?: ReadonlyMap<string, string>,
): string {
  const data = agentSchemaPageDataFromView(view, hasMigrate, inScope, enumConstants);
  if (data === undefined) return "";
  const page = renderDocPage("agent/schema.md", data, provider ?? frameworkTemplatesProvider, "agent/schema.md");
  // Keep one of the page's own trailing breaks (the template ends with one).
  return page.replace(/(\n)\n+$/, "$1");
}

/**
 * The view with its storage section's physical facts filled from the expected schema `meta
 * migrate` diffs against (SQL types, defaults, indexes, checks, constraint names, referential
 * actions). Only the TypeScript toolchain has that schema; a table it does not describe keeps
 * its nulls. The view is returned, changed in place.
 */
export function withPhysicalStorage(view: DocsView, schema: AgentSchemaInput): DocsView {
  const storage = view.storage;
  storage.physical = true;
  storage.dialect = schema.dialect;
  for (const table of storage.tables) {
    const match =
      schema.tables.find((t) => t.name === table.name && (t.schema ?? "") === table.schema) ??
      (table.schema === "" ? schema.tables.find((t) => t.name === table.name) : undefined);
    if (match === undefined) continue;
    for (const column of table.columns) {
      const c = match.columns.find((x) => x.name === column.name);
      if (c === undefined) continue;
      column.sqlType = schema.columnType(c);
      column.default = c.default?.value ?? null;
    }
    for (const fk of table.foreignKeys) {
      const f = match.foreignKeys.find(
        (x) => x.refTable === fk.refTable && x.columns.join("\0") === fk.columns.join("\0"),
      );
      if (f === undefined) continue;
      fk.name = f.name;
      fk.onDelete = f.onDelete ?? null;
      fk.onUpdate = f.onUpdate ?? null;
    }
    table.indexes = match.indexes.map((i) => ({ name: i.name, columns: [...i.columns], unique: i.unique }));
    table.checks = match.checks.map((c) => ({ name: c.name, expression: c.expression }));
  }
  return view;
}
