// Naming helpers — case conversion + pluralization for codegen output.
// All functions are pure. The strategy primitives (toSnakeCase, toKebabCase,
// applyColumnNamingStrategy, pluralize, DEFAULT_COLUMN_NAMING_STRATEGY) are
// re-exported from @metaobjectsdev/metadata so codegen + runtime + migrate
// share a single source of truth for how field/table names lower to columns.

import {
  applyColumnNamingStrategy,
  DEFAULT_COLUMN_NAMING_STRATEGY,
  effectiveJsonNameOf,
  isMetaField,
  physicalNamingOf,
  resolveColumnName,
  collectionNameOf,
  pluralize,
  pluralizeTableNameLegacy,
  toKebabCase,
  toSnakeCase,
  type ColumnNamingStrategy,
  type MetaData,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import { key as tsKey, str as tsStr } from "./writer/ts-writer.js";
import { flatSurfaceFields } from "./flattened.js";

export { pluralize, toSnakeCase } from "@metaobjectsdev/metadata";

/**
 * Convert snake_case to camelCase. Preserves already-camelCase input.
 */
export function toCamelCase(s: string): string {
  return s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Capitalize the first character of a string (camelCase → PascalCase).
 */
export function toPascalCase(s: string): string {
  return s.length > 0 ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/**
 * PascalCase entity → strategy-applied plural for a DEFAULT PHYSICAL DB table
 * name — the fallback `drizzle-schema.ts` uses when `obj.dbTable` is absent
 * (no declared/resolved primary source). Frozen at the legacy suffix-only
 * rule (`pluralizeTableNameLegacy`), NOT the already-plural-aware `pluralize`
 * every API/code-surface name uses — this is a physical name, so an
 * already-plural entity's default table must keep doubling exactly like
 * `resolveTableName`'s own no-source fallback and `MetaSource.physicalName`
 * step 4 (both in `@metaobjectsdev/metadata`), or `meta migrate` would see a
 * different default and propose a rename nobody asked for.
 */
export function tableNameFromEntity(
  entityName: string,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
): string {
  return applyColumnNamingStrategy(pluralizeTableNameLegacy(entityName), strategy);
}

/** camelCase or PascalCase field → strategy-applied DB column name. */
export function columnNameFromField(
  fieldName: string,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
): string {
  return applyColumnNamingStrategy(fieldName, strategy);
}

/**
 * PascalCase projection name → "v" + separator + strategy applied (not pluralized).
 * E.g. "ProgramSummary" + snake_case → "v_program_summary". The separator is the one the
 * strategy puts between words ("v-program-summary" under kebab-case), else "_" (a strategy that
 * joins words with nothing: "v_ProgramSummary" under literal and pascal). It is read from the
 * strategy itself, never from its name, so an application's strategy gets the same treatment.
 */
export function viewNameFromProjection(
  projectionName: string,
  strategy: ColumnNamingStrategy,
): string {
  return "v" + wordSeparatorOf(strategy) + applyColumnNamingStrategy(projectionName, strategy);
}

/** What `strategy` writes between two words: the middle of its answer for the two-word probe
 *  "aB" when that is one non-alphanumeric character ("a_b", "a-b"), else "_". */
function wordSeparatorOf(strategy: ColumnNamingStrategy): string {
  const probe = applyColumnNamingStrategy("aB", strategy);
  return probe.length === 3
    && probe[0]!.toLowerCase() === "a"
    && probe[2]!.toLowerCase() === "b"
    && !/[\p{L}\p{N}]/u.test(probe[1]!)
    ? probe[1]!
    : "_";
}

/** Codegen control over how an entity name lowers to its collection (table)
 *  variable name. Both knobs are project-level codegen config (ADR-0001 —
 *  naming is a per-port codegen concern, NOT a metadata attribute), so they
 *  carry no cross-port conformance cost. */
export interface CollectionNameOptions {
  /** Auto-pluralize the camelCase entity name. Default `true` (e.g.
   *  `AgentConfig` → `agentConfigs`). Set `false` to keep it singular
   *  (`agentConfig`). */
  pluralize?: boolean;
  /** Per-entity exact var-name overrides, keyed by the bare entity name. Wins
   *  over `pluralize` — the escape hatch for the handful of tables a global
   *  rule gets wrong (e.g. `{ AuditLog: "auditLog", LlmTierConfig: "llmTierConfig" }`). */
  overrides?: Record<string, string>;
}

/** PascalCase entity → camelCase Drizzle table variable. Auto-pluralizes by
 *  default; `opts` lets a project turn pluralization off globally and/or pin
 *  exact names per entity. With no `opts` the behavior is the historical
 *  always-pluralize (callers like the relation-resolver that only need the
 *  cosmetic query-API member name pass nothing). */
export function variableNameFromEntity(entityName: string, opts?: CollectionNameOptions): string {
  const override = opts?.overrides?.[entityName];
  if (override !== undefined && override.length > 0) return override;
  const camel = toCamelCase(entityName.charAt(0).toLowerCase() + entityName.slice(1));
  return opts?.pluralize === false ? camel : pluralize(camel);
}

// ---------------------------------------------------------------------------
// Generated CRUD-helper symbol names (single source of truth).
//
// The queries generator (templates/queries.ts) emits one exported async function
// per CRUD verb whose NAME is derived purely from the entity name. These helpers
// are the canonical spelling of those names so anything that needs to REFER to a
// generated symbol (e.g. the api-docs ApiModel builder) derives the exact same
// string the generator emits — no drift, no invented names. The queries template
// itself uses these so the two can never disagree.
// ---------------------------------------------------------------------------

/** Generated read-by-PK helper name: `find<Entity>ById`. */
export function findByIdFnName(entityName: string): string {
  return `find${entityName}ById`;
}

/**
 * Generated read-by-unique-key helper name: `find<Entity>By<Field>[And<Field>…]`, for the fields of
 * an `identity.secondary` in their declared order.
 */
export function findByKeyFnName(entityName: string, keyFields: readonly string[]): string {
  return `find${entityName}By${keyFields.map((f) => f.charAt(0).toUpperCase() + f.slice(1)).join("And")}`;
}

/** Generated list helper name: `list<Plural>` (PascalCase plural, {@link collectionPascal}). */
export function listFnName(entity: string | MetaData): string {
  return `list${collectionPascal(entity)}`;
}

/**
 * The `<Plural>` of a generated symbol: an object's collection name (its own `@collectionName`,
 * else the project's `naming.collections` pluralizer over its name), first letter upper-cased.
 * Given only a bare name, with no model at hand, the standard pluralization of it. For an
 * object that declares neither, the two agree.
 */
export function collectionPascal(entity: string | MetaData): string {
  const plural = typeof entity === "string" ? pluralize(entity) : collectionNameOf(entity);
  return plural.charAt(0).toUpperCase() + plural.slice(1);
}

/**
 * The `<Plural>` segment for a generated symbol pair that names a LIST form beside a
 * BARE-name detail/singular form IN THE SAME SCOPE with no verb prefix to tell them
 * apart — the TanStack hooks file's `use<Entity>(id)` / `use<Plural>(filter)` pair is
 * the one caller (`listFnName` etc. above always carry a verb prefix like `list`/`find`,
 * so they never collide with anything).
 *
 * `pluralize` now leaves an already-plural entity name unchanged (`Stats` → `Stats`), so
 * for such a name `pluralize(entityName) === entityName` — e.g. `useStats` for BOTH the
 * detail hook and the list hook, a duplicate function declaration. This appends `List`
 * in exactly that case, never otherwise: `Post` → `Posts` (unaffected), `Stats` →
 * `StatsList`.
 */
export function hookListNameSegment(entity: string | MetaData): string {
  const entityName = typeof entity === "string" ? entity : entity.name;
  const plural = collectionPascal(entity);
  return plural === entityName ? `${entityName}List` : plural;
}

/** Generated create helper name: `create<Entity>`. */
export function createFnName(entityName: string): string {
  return `create${entityName}`;
}

/** Generated insert-preserving helper name: `insertPreserving<Entity>` (#203 —
 *  the import/restore/replication escape hatch that writes @autoSet columns
 *  verbatim). Emitted only for entities that declare @autoSet fields. */
export function insertPreservingFnName(entityName: string): string {
  return `insertPreserving${entityName}`;
}

/** Generated update helper name: `update<Entity>`. */
export function updateFnName(entityName: string): string {
  return `update${entityName}`;
}

/** Generated delete-by-PK helper name: `delete<Entity>ById`. */
export function deleteByIdFnName(entityName: string): string {
  return `delete${entityName}ById`;
}

// ---------------------------------------------------------------------------
// ADR-0038 — reverse-relationship navigation as explicit FK finders.
//
// For each FK relationship (entity `E` references entity `T` via an
// `identity.reference` FK field), `E`'s query surface gains a finder returning
// the `E` rows matching a given `T` id. Two variants: a single-value finder and
// a batched (anti-N+1) `…In` finder.
//
// CANONICAL NAMING CONVENTION (the cross-port contract — every port replicates
// this spelling exactly):
//
//   find<EPlural>By<FkField>(value)      → SELECT … FROM E WHERE <fkColumn> = ?
//   find<EPlural>By<FkField>In(values)   → SELECT … FROM E WHERE <fkColumn> IN (…)
//
// where:
//   - <EPlural>  is the source entity name pluralized, PascalCase
//     (`GameSession` → `GameSessions`) — the same spelling `list<Plural>` uses.
//   - <FkField>  is the FK FIELD name (NOT the relationship/navigation name and
//     NOT the raw column), PascalCased, with a single trailing `Id` dropped if
//     present. The FK field name is unique within an entity, so the finder name
//     is unique by construction — this is what dissolves the same-pair collision
//     and removes any need for a naming attribute.
//
// SAME-PAIR EXAMPLE (GameSession has THREE FKs to Scene):
//   FK field `currentSceneId`           → findGameSessionsByCurrentScene
//   FK field `lastOpeningNarrativeSceneId` → findGameSessionsByLastOpeningNarrativeScene
//   FK field `transitioningFromSceneId` → findGameSessionsByTransitioningFromScene
// Three distinct finders — no collision.
// ---------------------------------------------------------------------------

/**
 * Lower an FK field name to the `<FkField>` segment of a reverse finder name:
 * PascalCase the field, then drop a single trailing `Id` if present.
 * E.g. `currentSceneId` → `CurrentScene`, `authorId` → `Author`, `scene` → `Scene`.
 */
export function reverseFinderFkSegment(fkFieldName: string): string {
  const pascal = toPascalCase(toCamelCase(fkFieldName));
  // Drop a single trailing "Id" (but not a bare "Id" — that would yield "").
  return pascal.length > 2 && pascal.endsWith("Id") ? pascal.slice(0, -2) : pascal;
}

/** Generated reverse single-value finder name: `find<EPlural>By<FkField>`. */
export function reverseFinderFnName(sourceEntity: string | MetaData, fkFieldName: string): string {
  return `find${collectionPascal(sourceEntity)}By${reverseFinderFkSegment(fkFieldName)}`;
}

/** Generated reverse batched finder name: `find<EPlural>By<FkField>In`. */
export function reverseFinderInFnName(sourceEntity: string | MetaData, fkFieldName: string): string {
  return `${reverseFinderFnName(sourceEntity, fkFieldName)}In`;
}

/**
 * The destructured single-row LOCAL variable name used beside a collection variable in
 * the same generated statement — `queries.ts`'s create/update/insertPreserving/findById
 * bodies: `const [<row>] = await db.X(<collectionVarName>)...`.
 *
 * Ordinarily just the bare camelCase entity name (`Post` → `post`). But `pluralize` now
 * leaves an already-plural entity name unchanged, so for such a name the
 * COLLECTION variable `ctx.collectionName` returns is the SAME bare camelCase string —
 * `programPurchaseStats` names both the Drizzle table export and this local row variable.
 * Left alone, that produces `const [programPurchaseStats] = await
 * db.insert(programPurchaseStats)...`: the destructuring target referenced inside its own
 * initializer, a block-scoped "used before its declaration" compile error. This appends a
 * `Row` suffix ONLY in that exact collision case — every ordinary entity keeps the
 * existing bare camelCase local-variable spelling (`const [post] = await
 * db.insert(posts)...`).
 *
 * The same suffix applies when the bare spelling is a reserved word: an entity named `Case`
 * or `Default` would otherwise emit `const [case] = …`, which does not parse.
 */
export function singleRowVarName(entityName: string, collectionVarName: string): string {
  const bare = entityName.charAt(0).toLowerCase() + entityName.slice(1);
  return bare === collectionVarName || TS_RESERVED_WORDS.has(bare) ? `${bare}Row` : bare;
}

/** Words a TypeScript `const` or parameter binding cannot be named (ECMAScript reserved words, strict mode included). */
export const TS_RESERVED_WORDS: ReadonlySet<string> = new Set([
  "arguments", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete",
  "do", "else", "enum", "eval", "export", "extends", "false", "finally", "for", "function", "if", "implements",
  "import", "in", "instanceof", "interface", "let", "new", "null", "package", "private", "protected",
  "public", "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "var",
  "void", "while", "with", "yield",
]);

/**
 * A metadata field name as a safe TypeScript parameter identifier: unchanged for ordinary
 * names, or suffixed with `Value` when it is a JS/TS reserved word or collides with a fixed
 * local parameter in the generated function (`db`, `patch`, `opts`, ...).
 */
export function safeParamName(name: string, reservedLocals?: ReadonlySet<string>): string {
  return TS_RESERVED_WORDS.has(name) || reservedLocals?.has(name) ? `${name}Value` : name;
}

/**
 * Map every field in `fieldNames` to its safe TypeScript parameter identifier, throwing a clear
 * error naming both declared fields when two distinct fields would collide on one parameter name.
 */
export function checkParamCollisions(
  ownerName: string,
  fieldNames: readonly string[],
  reservedLocals?: ReadonlySet<string>,
): Map<string, string> {
  const seen = new Map<string, string>();
  const mapping = new Map<string, string>();
  for (const field of fieldNames) {
    const param = safeParamName(field, reservedLocals);
    const prior = seen.get(param);
    if (prior !== undefined && prior !== field) {
      throw new Error(
        `${ownerName}: fields "${prior}" and "${field}" both map to generated TypeScript parameter "${param}". ` +
        "Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name.",
      );
    }
    seen.set(param, field);
    mapping.set(field, param);
  }
  return mapping;
}

/**
 * Generated Fastify route-registrar name: camelCase `<entity>Routes`. The routes
 * generator (templates/routes-file.ts) emits a single exported
 * `export async function <entity>Routes(fastify)` that mounts the entity's CRUD
 * verb set — this is the symbol an adopter imports to wire the endpoints. Kept
 * here as the single source of truth so the routes template and the api-docs
 * ApiModel builder derive the exact same spelling (no drift).
 */
export function routesHandlerName(entityName: string): string {
  return `${entityName.charAt(0).toLowerCase()}${entityName.slice(1)}Routes`;
}


/**
 * The PascalCase base every generated symbol for a `template.*` node is built from —
 * `render<Base>`, `parse<Base>`, `safeParse<Base>`, `<Base>Schema`, `<Base>Data`,
 * `<Base>ValidationError`, `extractLenient<Base>WithLoader`.
 *
 * Kept here, and used by ALL of the template emitters, because they disagreed. Three
 * generators named the same node three ways: `promptRender()`'s handle applied a private
 * `pascal()` (`renderTriageTicket`), while `outputParser()` and the render-helper
 * concatenated the raw name (`parsetriageTicket`, `type triageTicketData`). One `meta gen`
 * run, one template, two conventions — and the skill's own examples use the lower-camel
 * spelling that triggers it, so following the documentation is what produced it.
 *
 * An UpperCamel template name is unaffected (`pascal("TriageTicket") === "TriageTicket"`),
 * so this only moves symbols for lower-camel names, which are exactly the ones that were
 * spelled inconsistently.
 */
export function templateSymbolBase(templateName: string): string {
  return templateName.length > 0
    ? templateName[0]!.toUpperCase() + templateName.slice(1)
    : templateName;
}

// Re-exported here for callers that import from codegen-ts's naming module.
export { toKebabCase };

// ---------------------------------------------------------------------------
// ADR-0079 — per-field JSON property name (@jsonName) and prepared FieldNames.
// ---------------------------------------------------------------------------

/** Prepared names for one field across every TypeScript namespace so emitters cannot mix them. */
export interface ResolvedFieldNames {
  /** Logical model name (`field.name`). */
  readonly model: string;
  /** Effective JSON wire name (`@jsonName` when set/inherited, else `field.name`). */
  readonly json: string;
  /** TypeScript object-literal / type property key for `json` (quoted when non-identifier). */
  readonly jsonKey: string;
  /** TypeScript string literal for `json` (`JSON.stringify(json)`). */
  readonly jsonLit: string;
  /** Physical database column name (independent of `@jsonName`). */
  readonly column: string;
  /** TypeScript member property access on `target` (`target.foo` or `target["content-type"]`). */
  memberOf(target: string): string;
}

const VALID_TS_IDENT = /^[A-Za-z_$][\w$]*$/;

/** Format a property read on `target` for `prop` (`target.foo` or `target["foo-bar"]`). */
export function memberAccess(target: string, prop: string): string {
  return VALID_TS_IDENT.test(prop) ? `${target}.${prop}` : `${target}[${tsStr(prop)}]`;
}

/** Build the prepared {@link ResolvedFieldNames} record for `field`. */
export function fieldNamesOf(field: MetaField, columnNaming?: ColumnNamingStrategy): ResolvedFieldNames {
  const json = field.effectiveJsonName;
  const strategy = columnNaming ?? physicalNamingOf(field).columns;
  return {
    model: field.name,
    json,
    jsonKey: tsKey(json),
    jsonLit: tsStr(json),
    column: resolveColumnName(field, strategy),
    memberOf: (target: string) => memberAccess(target, json),
  };
}

/** Effective JSON property name of a field (`@jsonName` when set/inherited, else `field.name`). */
export function jsonNameOf(field: MetaData): string {
  return isMetaField(field) ? field.effectiveJsonName : effectiveJsonNameOf(field);
}

/** True when any field in `fields` carries an effective `@jsonName` different from `field.name`. */
export function hasJsonNameRemap(fields: readonly MetaField[]): boolean {
  return fields.some((f) => f.effectiveJsonName !== f.name);
}

/** Map of `jsonName -> field.name` for flat-surface fields on `obj` whose `@jsonName` differs from `field.name`. */
export function jsonNameColumnMap(obj: MetaObject): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of flatSurfaceFields(obj)) {
    const j = f.effectiveJsonName;
    if (j !== f.name) out[j] = f.name;
  }
  return out;
}
