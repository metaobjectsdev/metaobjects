// What the service layer covers (ADR-0067 §1, layer 4), for one model.
//
// Engine, not emit: `serviceFile()` and `serviceRoutesFile()` render these records, and an ejected
// copy of either keeps calling this walk, so which objects get a service operation, what the
// operations are named and where their files go stays packaged while the files' shape is the
// adopter's.
//
// Covered: every object the flat routes serve, keyed by a single-field primary identity where it
// has a key. A concrete `object.entity` whose primary source is a writable `source.rdb` gets the
// five derived operations (list, get, create, update and delete); a write-through entity reads
// through its replica view and writes its table. A single-table (TPH) hierarchy's discriminator
// base gets a polymorphic list and get, and each concrete subtype the five operations, scoped to its
// discriminator value. A projection gets a list, and a get when it has a key; a served report a
// list (with its row cap, and its export when `report-export` is wired). Every many-to-many
// relationship of a covered entity gets a traversal query. An entity also gets a command per
// transition that derives one (ADR-0066 §2, under `rules.lifecycle.commands`), and the package's
// declared operations that act on a covered entity or on none.

import type { ReferenceKeyPair } from "@metaobjectsdev/metadata";
import { libraryManifests, type LibraryManifest } from "@metaobjectsdev/metadata/library";
import { CodegenError } from "./errors.js";
import {
  API_GUARD_REQUIRED,
  API_SUBTYPE_OPERATIONAL,
  APP_ATTR_PROVIDES,
  APP_ATTR_RUNS_AS,
  DB_COLUMN_TYPE_JSONB,
  FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_OBJECT,
  BINDING_ATTR_METHOD,
  BINDING_ATTR_PATH,
  IDENTITY_ATTR_FIELDS,
  OBJECT_SUBTYPE_ENTITY,
  OBJECT_SUBTYPE_VALUE,
  OPERATION_ATTR_ERRORS,
  OPERATION_ATTR_INPUT_REF,
  OPERATION_ATTR_MANY,
  OPERATION_ATTR_OUTPUT_REF,
  OPERATION_ATTR_PERMISSION,
  OPERATION_ATTR_TRANSITIONS,
  OPERATION_SUBTYPE_COMMAND,
  TRANSITION_ATTR_CONDITION,
  BINDING_SUBTYPE_REST,
  GRANT_ATTR_API,
  GRANT_ATTR_CREDENTIAL,
  GRANT_SUBTYPE_API,
  ROLE_ATTR_CREDENTIAL,
  ROLE_ATTR_MEMBER_OF,
  TYPE_API,
  TYPE_APP,
  TYPE_BINDING,
  TYPE_CREDENTIAL,
  TYPE_GRANT,
  TYPE_OPERATION,
  TYPE_ROLE,
  TYPE_SYSTEM,
  TYPE_TRANSITION,
  apiGuardOf,
  borrowedKeyFieldsOf,
  claimedTransitions,
  commandPermission,
  crudPermission,
  derivedCommandsOf,
  effectivePackageOf,
  isMetaObject,
  isOwnTopLevel,
  isPublicPoint,
  lifecyclesOf,
  lookupReference,
  modelOperations,
  needsPermissionName,
  operationIsKeyed,
  operationPermission,
  operationTarget,
  refTarget,
  rulesSettingsOfModel,
  topLevelNodeOf,
  transitionFrom,
  transitionTo,
  type MetaData,
  type MetaRoot,
  type MetaObject,
  type RulesSettings,
  type TenantScopedClass,
} from "@metaobjectsdev/metadata";
import { restPath } from "./templates/entity-ui-descriptor.js";
import { packageToPath } from "./import-path.js";
import { posix } from "node:path";
import { contractSpecifier, hasObjectContract, noObjectContractReason } from "./contract-walk.js";
import { HTTP_RUNTIME_MODULES, HTTP_RUNTIME_PACKAGE, type HttpRuntimeModule } from "./owned-runtime.js";
import type { ExtStyle, RenderContext } from "./render-context.js";
import type { GenContext } from "./generator.js";
import { effectivePackage } from "./docs-paths.js";
import { generatableObjects, hasAnyRdbSource, hasWritableRdbSource } from "./source-detect.js";
import { isAbstract } from "./instance-artifacts.js";
import { isProjection, isWriteThrough } from "./projection/projection-detector.js";
import { declaresTphDiscriminator, isTphSubtype, tphDiscriminatorBase, tphDiscriminatorPin, tphStorageObject } from "./tph.js";
import { isReport } from "./source-detect.js";
import { hasCompositeKey, itemRouteField, servesReadApi } from "./api-surface.js";
import { tphPlan } from "./templates/tph-discriminator.js";
import { buildRelationMap, type RelationMap } from "./relation-resolver.js";
import { getPkFields, pkInfoOf } from "./pk-resolver.js";
import { isAppendOnlyObject, refusedVerb } from "./append-only.js";
import { rulesNamesOf } from "./rules-walk.js";
import { isSharedObject, rowCheckOn, stampsTenant, tenantModelOf, tenantOfModel, tenantScopedClassOf, type TenantModel } from "./service-tenancy.js";
import { listFnName, toCamelCase, toPascalCase, toSnakeCase } from "./naming.js";

/** The folder a package's service files go in, under the package's directory in either layout. */
export const SERVICE_DIR = "service";

/** The service module's index file: the operations interface and its factory. */
export const SERVICE_INDEX_FILE = "index.ts";

/** The five derived operations of an entity, in the order the files and the interface list them. */
export const DERIVED_OPERATIONS = ["list", "get", "create", "update", "delete"] as const;
export type DerivedOperation = (typeof DERIVED_OPERATIONS)[number];

/** One move of a lifecycle (ADR-0066 §2), as the guarded update makes it. */
export interface ServiceTransition {
  readonly name: string;
  /** The lifecycle's field. */
  readonly field: string;
  readonly from: readonly string[];
  readonly to: string;
  /** The `@condition` node (attr.expression), when the move has one. */
  readonly condition: unknown;
}

/** One lifecycle of an entity: its field and its initial state (the enum's `@default`). */
export interface ServiceLifecycle {
  readonly field: string;
  readonly initial: string | undefined;
}

/** The command a transition derives on an entity (ADR-0066 §2): it takes the key and makes the move. */
export interface ServiceTransitionCommand {
  /** The service function: `<transition><Entity>` (`submitPurchaseRequest`). */
  readonly fn: string;
  readonly transition: ServiceTransition;
  /** The permission it asks the policy about; undefined when the transition is `@public`. */
  readonly permission: string | undefined;
}

/** What kind of object a service entity is: a writable entity, or a read-only projection or report. */
export type ServiceObjectKind = "entity" | "projection" | "report";

/** A single-table subtype's scope: its rows are the base table's rows whose `field` holds `value`. */
export interface ServiceDiscriminator {
  readonly field: string;
  readonly value: string;
}

/** A many-to-many traversal of a covered entity (FR-018): `GET <path>/:id/<name>`. */
export interface ServiceRelation {
  /** The service function: `<relation>Of<Entity>` (`tagsOfPost`). */
  readonly fn: string;
  /** The relationship's name: the path segment. */
  readonly name: string;
  readonly junction: MetaObject;
  /** The junction's field holding the source key, and the one holding the target key. */
  readonly sourceJoinField: string;
  readonly targetJoinField: string;
  /** Every column pair of each side's key, when it has more than one. */
  readonly sourceKeyPairs?: readonly ReferenceKeyPair[];
  readonly targetKeyPairs?: readonly ReferenceKeyPair[];
  /** The object whose table holds the target rows (a single-table subtype's base). */
  readonly target: MetaObject;
  /** The objects whose fields the target rows carry: the target, and a TPH base's subtypes. */
  readonly targetObjects: readonly MetaObject[];
  /** The target is a single-table subtype: only rows of its discriminator value. */
  readonly targetDiscriminator: ServiceDiscriminator | undefined;
  /** Undirected self-join: both junction columns are read. */
  readonly symmetric: boolean;
  /** The derived CRUD permission this traversal asks under `api.guard: required`: the target entity's `list`. */
  readonly permission: string;
  /** The tenant term the junction's rows and the target rows carry (ADR-0072), when they have a tenant. */
  readonly junctionTenant: TenantScopedClass | undefined;
  readonly targetTenant: TenantScopedClass | undefined;
}

/** One entity's service operations. */
export interface ServiceEntity {
  readonly obj: MetaObject;
  /** The field the primary identity names: the key a get, update or delete takes. */
  readonly keyField: string;
  /** The function name of each derived operation (`listAuthors`, `getAuthor`, ...). */
  readonly operations: Readonly<Record<DerivedOperation, string>>;
  /** The derived operations it has, in `DERIVED_OPERATIONS` order. */
  readonly verbs: readonly DerivedOperation[];
  readonly kind: ServiceObjectKind;
  /**
   * The object whose entity module exports the table the operations read and write: the object
   * itself, or a single-table subtype's discriminator base. A projection or report reads its view.
   */
  readonly storage: MetaObject;
  /** A write-through entity: reads go through its replica view, and a write is read back through it. */
  readonly readView: boolean;
  /** The REST path, before the API prefix (`/auths/bridge` for a single-table subtype). */
  readonly path: string;
  /** A single-table subtype's scope. */
  readonly discriminator: ServiceDiscriminator | undefined;
  /** The objects of its single-table hierarchy (the base and every concrete subtype), else just itself. */
  readonly hierarchy: readonly MetaObject[];
  /** Its many-to-many traversals. */
  readonly relations: readonly ServiceRelation[];
  /** The entity's lifecycles: the generic write path may not move them (409 `state_managed`). */
  readonly lifecycles: readonly ServiceLifecycle[];
  /** The commands its transitions derive, in lifecycle order. */
  readonly commands: readonly ServiceTransitionCommand[];
  /** Its tenant class and the references its writes check (ADR-0072); undefined when no row has a tenant. */
  readonly tenant: TenantModel | undefined;
  /** Its rows are only ever added (`appendOnly`, ADR-0074): it has no update, delete or transition. */
  readonly appendOnly: boolean;
  /**
   * The write verbs a project setting takes away: tenancy, every one on a shared object and the
   * create on the tenant itself; `appendOnly`, the update and the delete. The transport answers them `405 method_not_allowed`, as it does a projection's.
   */
  readonly refusedVerbs: readonly DerivedOperation[];
  /** The transitions of a shared or append-only object: each is a write, so its route answers 405 too. */
  readonly refusedTransitions: readonly string[];
}

/** A declared `operation.command` or `operation.query` (ADR-0066 §1). */
export interface ServiceOperation {
  /** The operation's name, which is its service function's. */
  readonly name: string;
  /** Full model name of the target entity or owning API/package (used as timer name). */
  readonly ownerName: string;
  readonly kind: "command" | "query";
  /** The covered entity it acts on, when it has one. */
  readonly target: ServiceEntity | undefined;
  /** Whether it addresses one row of the target by key (ADR-0066 §3). */
  readonly keyed: boolean;
  /** The `@inputRef` value object. */
  readonly input: MetaObject | undefined;
  /** The input's field that borrows the target's key, when the operation is keyed by its input. */
  readonly inputKeyField: string | undefined;
  /**
   * The input's array field that borrows the target's key: the operation acts on every row it
   * names, at the many-rows address, and the service loads and checks each of them.
   */
  readonly inputKeyListField: string | undefined;
  /** The `@outputRef` object. */
  readonly output: MetaObject | undefined;
  readonly many: boolean;
  /** The moves a command may make (`@transitions`), resolved on the target. */
  readonly transitions: readonly ServiceTransition[];
  /** The business errors a command's body may return (`@errors`). */
  readonly errors: readonly string[];
  /** The permission it asks the policy about; undefined when it is `@public`. */
  readonly permission: string | undefined;
  /** The REST method: `binding.rest @method`, else GET for a query and POST for a command. */
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** The REST path in the Fastify form (`/purchase-requests/:id/decision`), before the API prefix. */
  readonly path: string;
}

/** True when a declared operation's target has rows of a tenant, so it cannot run without one. */
export function operationNeedsTenant(op: ServiceOperation): boolean {
  const tenant = op.target?.tenant;
  return tenant !== undefined && (op.keyed || op.inputKeyListField !== undefined || stampsTenant(tenant));
}

/** One metadata package's service module. */
export interface ServicePackage {
  readonly package: string;
  readonly entities: readonly ServiceEntity[];
  /** The package's declared operations a service covers, in model order, once each. */
  readonly operations: readonly ServiceOperation[];
  /** Every permission a point of the package asks about, sorted, once each. */
  readonly permissions: readonly string[];
  /** The settings the model was loaded with (`rules.lifecycle.create` decides a create's states). */
  readonly settings: RulesSettings;
  /** True under `api.guard: required` (ADR-0066 Amendment 1): derived CRUD and traversals ask the policy. */
  readonly guarded: boolean;
  /**
   * True under `api.rowCheck: on` (ADR-0073): an operation on one record asks the policy with no row
   * (the gate), reads the row, then asks again with it. Never true unless {@link guarded}.
   */
  readonly rowCheck: boolean;
  /**
   * The type of the tenant's id, when the package needs one (`ServiceDeps.tenantOf`, ADR-0072): it
   * has an object whose rows carry a tenant, or a declared operation, whose body receives it.
   */
  readonly tenantId: "number" | "string" | undefined;
  /**
   * False when the store cannot hold a transaction across application code (Cloudflare D1): the
   * service generator's `interactiveTransactions` option, not the model's. Absent: true.
   */
  readonly interactiveTransactions?: boolean;
  /** A served report's row cap: the service generator's `reportMaxRows` option. Absent: 10000, the same in every port. */
  readonly reportMaxRows?: number;
}

export interface LibraryRuntimeInfo {
  /** Library name from its manifest (e.g. `"timers"`). */
  readonly library: string;
  /** Runtime package(s) declared in the library manifest for TypeScript. */
  readonly runtimePackages: readonly string[];
}

/**
 * Map each metadata package owned by a library whose manifest declares a TypeScript runtime
 * package (`runtime.typescript`) to that library's runtime info.
 *
 * `libraries` undefined means the caller never said which libraries are opted in (e.g. a
 * programmatic call without `libraries`): all shipped manifests apply. An empty array is
 * honoured: no library manifests apply (e.g. an ejected library the adopter owns).
 */
export function libraryRuntimeByPackage(
  libraries?: readonly LibraryManifest[],
): ReadonlyMap<string, LibraryRuntimeInfo> {
  const manifests = libraries ?? Object.values(libraryManifests());
  const out = new Map<string, LibraryRuntimeInfo>();
  for (const m of manifests) {
    const runtimePackages = m.runtime?.typescript;
    if (runtimePackages === undefined || runtimePackages.length === 0) continue;
    for (const pkg of m.packages ?? []) {
      out.set(pkg, { library: m.name, runtimePackages });
    }
  }
  return out;
}

export interface ServiceWalkOpts {
  /** Narrow which objects are covered (the generator's `filter` and the run's selection). */
  matches?: (obj: MetaObject) => boolean;
  /**
   * Opted-in library manifests from the run (`GenContext.libraries`). Absent: all shipped
   * manifests (`libraryManifests()`). Empty array: no library manifests apply.
   */
  libraries?: readonly LibraryManifest[];
  /**
   * Whether to skip declared operations owned by a library whose manifest names a TypeScript
   * runtime package (`runtime.typescript`). Defaults to `false` (include them) so callers that
   * inspect the model's operations (browser hooks, screen actions, places, Angular services,
   * OpenAPI, API clients, security tests) never drop operations of an ejected library. Only the
   * service and route generators pass `true` to skip files their library's runtime already serves.
   */
  skipRuntimeLibraryOperations?: boolean;
  /**
   * Whether to skip operations of a call-only `api.operational`: an API from an imported or
   * library package that no own app names in `@provides` AND an own app declares it calls via
   * `grant.api`. Defaults to `false` so `api-client` and `contract-types` keep every API. Only
   * `service`, `service-routes`, `service-routes-hono` and `security-tests` pass `true`.
   */
  skipCallOnlyApis?: boolean;
  /** Called once per skipped call-only API naming the API and why. */
  warn?: (msg: string) => void;
}

function libraryPackages(libraries?: readonly LibraryManifest[]): ReadonlySet<string> {
  const manifests = libraries ?? Object.values(libraryManifests());
  const out = new Set<string>();
  for (const m of manifests) {
    for (const pkg of m.packages ?? []) out.add(pkg);
  }
  return out;
}

function resolveRefNode(holder: MetaData, attr: string, raw: string, targetType: string): MetaData | undefined {
  if (raw === "") return undefined;
  const found = lookupReference(holder, attr, raw, { targetType });
  if (found.ambiguous !== undefined) return undefined;
  const node = found.path?.[found.path.length - 1];
  return node?.type === targetType ? node : undefined;
}

function heldGrantsOfRole(role: MetaData, seen = new Set<MetaData>()): MetaData[] {
  if (seen.has(role)) return [];
  seen.add(role);
  const out: MetaData[] = [];
  for (const c of role.children()) {
    if (c.type === TYPE_GRANT) out.push(c);
  }
  for (const ref of stringsOf(role, ROLE_ATTR_MEMBER_OF)) {
    const group = resolveRefNode(role, ROLE_ATTR_MEMBER_OF, ref, TYPE_ROLE);
    if (group !== undefined) out.push(...heldGrantsOfRole(group, seen));
  }
  return out;
}

/**
 * The `api.operational` nodes this project only calls: each comes from an imported or library
 * package, no app in this project's own sources names it in `@provides`, and an app in this
 * project's own sources declares it calls it (`grant.api` on the role its `@runsAs` resolves to,
 * directly or through `@memberOf` groups).
 */
export function callOnlyApisOf(root: MetaRoot, libraries?: readonly LibraryManifest[]): ReadonlySet<MetaData> {
  const libPkgs = libraryPackages(libraries);
  const ownProvided = new Set<MetaData>();
  const ownCalled = new Set<MetaData>();
  for (const node of root.children()) {
    if (node.type !== TYPE_SYSTEM || !isOwnTopLevel(root, node)) continue;
    for (const child of node.children()) {
      if (child.type !== TYPE_APP) continue;
      for (const ref of stringsOf(child, APP_ATTR_PROVIDES)) {
        const api = resolveRefNode(child, APP_ATTR_PROVIDES, ref, TYPE_API);
        if (api !== undefined) ownProvided.add(api);
      }
      const runsAs = child.attr(APP_ATTR_RUNS_AS);
      if (typeof runsAs === "string" && runsAs !== "") {
        const role = resolveRefNode(child, APP_ATTR_RUNS_AS, runsAs, TYPE_ROLE);
        if (role !== undefined) {
          for (const g of heldGrantsOfRole(role)) {
            if (g.subType !== GRANT_SUBTYPE_API) continue;
            const apiRef = g.attr(GRANT_ATTR_API);
            if (typeof apiRef === "string") {
              const api = resolveRefNode(g, GRANT_ATTR_API, apiRef, TYPE_API);
              if (api !== undefined) ownCalled.add(api);
            }
          }
        }
      }
    }
  }
  const out = new Set<MetaData>();
  for (const api of root.children()) {
    if (api.type !== TYPE_API || api.subType !== API_SUBTYPE_OPERATIONAL) continue;
    const pkg = effectivePackageOf(api);
    const fromImportedOrLibrary = !isOwnTopLevel(root, api) || libPkgs.has(pkg);
    if (!fromImportedOrLibrary) continue;
    if (ownProvided.has(api)) continue;
    if (!ownCalled.has(api)) continue;
    out.add(api);
  }
  return out;
}

/** Whether `obj` gets service operations: every object the flat routes serve, with a single key where it has one. */
export function hasServiceOperations(obj: MetaObject): boolean {
  if (!servesReadApi(obj)) return false;
  if (isProjection(obj)) return true;
  if (obj.subType !== OBJECT_SUBTYPE_ENTITY || !hasWritableRdbSource(obj)) return false;
  return serviceKeyField(obj) !== undefined;
}

/** The verbs, storage, path and scope of a covered object. */
function shapeOf(obj: MetaObject, root: MetaRoot): Pick<ServiceEntity, "kind" | "verbs" | "storage" | "readView" | "path" | "discriminator" | "hierarchy"> {
  const path = restPath(obj);
  if (isProjection(obj)) {
    const keyed = itemRouteField(obj) !== undefined;
    return { kind: isReport(obj) ? "report" : "projection", verbs: keyed ? ["list", "get"] : ["list"], storage: obj, readView: false, path, discriminator: undefined, hierarchy: [obj] };
  }
  const pin = tphDiscriminatorPin(obj);
  const base = tphDiscriminatorBase(obj);
  if (pin !== undefined && base !== undefined) {
    const plan = tphPlan(base, root);
    const hierarchy = plan === null ? [base, obj] : [base, ...plan.subtypes.map((st) => st.entity)];
    return { kind: "entity", verbs: DERIVED_OPERATIONS, storage: base, readView: false, path, discriminator: { field: pin.fieldName, value: pin.value }, hierarchy };
  }
  const plan = declaresTphDiscriminator(obj) ? tphPlan(obj, root) : null;
  if (plan !== null) {
    // The polymorphic base is read-only by construction: the union has no single writable shape.
    return { kind: "entity", verbs: ["list", "get"], storage: obj, readView: false, path, discriminator: undefined, hierarchy: [obj, ...plan.subtypes.map((st) => st.entity)] };
  }
  return { kind: "entity", verbs: DERIVED_OPERATIONS, storage: tphStorageObject(obj), readView: isWriteThrough(obj), path, discriminator: undefined, hierarchy: [obj] };
}

/** The many-to-many traversals `obj` resolves (the relation map's rule, the flat routes' too). */
function relationsOf(obj: MetaObject, relationMap: RelationMap, root: MetaRoot): ServiceRelation[] {
  const out: ServiceRelation[] = [];
  for (const e of relationMap.get(obj.name) ?? []) {
    if (e.junction === undefined || e.sourceJoinField === undefined || e.targetJoinField === undefined) continue;
    const target = tphStorageObject(e.target);
    const plan = declaresTphDiscriminator(e.target) ? tphPlan(e.target, root) : null;
    const pin = tphDiscriminatorPin(e.target);
    out.push({
      junctionTenant: tenantScopedClassOf(e.junction, root),
      targetTenant: tenantScopedClassOf(e.target, root),
      fn: `${toCamelCase(e.name)}Of${obj.name}`,
      name: e.name,
      junction: e.junction,
      sourceJoinField: e.sourceJoinField,
      targetJoinField: e.targetJoinField,
      ...(e.sourceKeyPairs !== undefined ? { sourceKeyPairs: e.sourceKeyPairs } : {}),
      ...(e.targetKeyPairs !== undefined ? { targetKeyPairs: e.targetKeyPairs } : {}),
      target,
      targetObjects: plan === null ? [e.target] : [e.target, ...plan.subtypes.map((st) => st.entity)],
      targetDiscriminator: pin === undefined ? undefined : { field: pin.fieldName, value: pin.value },
      symmetric: e.symmetric === true,
      permission: crudPermission(e.target, "list"),
    });
  }
  return out;
}

/** The single field a service operation addresses a row by, or undefined for a composite or absent key. */
export function serviceKeyField(obj: MetaObject): string | undefined {
  const pk = pkInfoOf(obj);
  if (pk === undefined) return undefined;
  const fields = obj.primaryIdentity()?.attr(IDENTITY_ATTR_FIELDS);
  if (Array.isArray(fields) && fields.length !== 1) return undefined;
  return pk.fieldName;
}

/** The derived operation names of `obj`. */
export function serviceOperationNames(obj: MetaObject): Readonly<Record<DerivedOperation, string>> {
  return {
    list: listFnName(obj),
    get: `get${obj.name}`,
    create: `create${obj.name}`,
    update: `update${obj.name}`,
    delete: `delete${obj.name}`,
  };
}

/**
 * What the project's `tenancy` and `appendOnly` settings ask of `obj`'s operations. A shared object
 * is read by every tenant and written by none, so its writes are refused; a tenant is created by a
 * declared operation; an append-only object is never updated or deleted.
 */
function settingsShape(obj: MetaObject, root: MetaRoot, verbs: readonly DerivedOperation[], commands: readonly ServiceTransitionCommand[]) {
  const tenant = tenantModelOf(obj, root);
  const shared = isSharedObject(obj, root);
  const appendOnly = isAppendOnlyObject(obj);
  const taken = (v: DerivedOperation) => refusedVerb(obj, root, v);
  return {
    tenant,
    appendOnly,
    verbs: verbs.filter((v) => !taken(v)),
    refusedVerbs: verbs.filter(taken),
    commands: shared || appendOnly ? [] : commands,
    refusedTransitions: shared || appendOnly ? commands.map((c) => c.transition.name) : [],
  };
}

function transitionOf(t: MetaData, field: string): ServiceTransition {
  return { name: t.name, field, from: transitionFrom(t), to: transitionTo(t) ?? "", condition: t.attr(TRANSITION_ATTR_CONDITION) };
}

function stringsOf(node: MetaData, attr: string): string[] {
  const v = node.attr(attr);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? [v] : [];
}

/** A point that asks about a derived name is refused under `rules.permissions.names: require`. */
function requireDeclared(settings: RulesSettings, node: MetaData, what: string, derived: string | undefined): void {
  if (settings.permissionNames === "require" && needsPermissionName(node)) {
    throw new CodegenError(
      `service: ${what} declares no @permission and is not @public, and rules.permissions.names is "require"; declare its permission (it would derive "${derived}")`,
    );
  }
}

function entityRules(obj: MetaObject, claimed: ReturnType<typeof claimedTransitions>, settings: RulesSettings) {
  const lifecycles = lifecyclesOf(obj);
  const fieldOf = new Map<MetaData, string>();
  for (const l of lifecycles) for (const t of l.transitions) fieldOf.set(t, l.field.name);
  const commands = derivedCommandsOf(obj, claimed, settings).map((t) => {
    requireDeclared(settings, t, `transition ${obj.name}.${fieldOf.get(t)}.${t.name}`, commandPermission(obj, t));
    return {
      fn: `${toCamelCase(t.name)}${obj.name}`,
      transition: transitionOf(t, fieldOf.get(t) ?? ""),
      permission: commandPermission(obj, t),
    };
  });
  return { lifecycles: lifecycles.map((l) => ({ field: l.field.name, initial: l.initial })), commands };
}

function asObject(node: MetaData | undefined): MetaObject | undefined {
  return node !== undefined && isMetaObject(node) ? node : undefined;
}

function operationOf(op: MetaData, target: ServiceEntity | undefined, settings: RulesSettings): ServiceOperation {
  const kind = op.subType === OPERATION_SUBTYPE_COMMAND ? "command" : "query";
  requireDeclared(settings, op, `operation ${op.name}`, operationPermission(op));
  const input = asObject(refTarget(op, OPERATION_ATTR_INPUT_REF));
  const keyed = target !== undefined && operationIsKeyed(op);
  const borrowed = target === undefined || input === undefined ? [] : borrowedKeyFieldsOf(input, target.obj);
  const lifecycles = target === undefined ? [] : lifecyclesOf(target.obj);
  const names = new Set(kind === "command" ? stringsOf(op, OPERATION_ATTR_TRANSITIONS) : []);
  const transitions = lifecycles.flatMap((l) => l.transitions.filter((t) => names.has(t.name)).map((t) => transitionOf(t, l.field.name)));
  if (target?.appendOnly === true && transitions.length > 0) {
    throw new CodegenError(
      `service: command ${op.name} lists @transitions, and '${target.obj.resolutionKey()}' is @appendOnly, so no generated code may move its rows`,
    );
  }
  // The service is the HTTP surface, so the binding it reads is the rest one, chosen by subtype:
  // another binding kind carries no method or path.
  const binding = op.children().find((c) => c.type === TYPE_BINDING && c.subType === BINDING_SUBTYPE_REST);
  const declaredMethod = binding?.attr(BINDING_ATTR_METHOD);
  const declaredPath = binding?.attr(BINDING_ATTR_PATH);
  const method = (typeof declaredMethod === "string" ? declaredMethod : kind === "query" ? "GET" : "POST") as ServiceOperation["method"];
  const base = target === undefined ? "" : restPath(target.obj);
  const path = typeof declaredPath === "string"
    ? declaredPath.replace(/\{([^}]*)\}/g, ":$1")
    : keyed ? `${base}/:${target!.keyField}/${op.name}` : `${base}/${op.name}`;
  const ownerName = target !== undefined
    ? target.obj.resolutionKey()
    : op.parent?.type === TYPE_API
      ? op.parent.resolutionKey()
      : effectivePackageOf(topLevelNodeOf(op)) || op.name;
  return {
    name: op.name,
    ownerName,
    kind,
    target,
    keyed,
    input,
    inputKeyField: keyed ? borrowed[0]?.name : undefined,
    inputKeyListField: !keyed && borrowed.length === 1 && borrowed[0]!.resolvedIsArray() ? borrowed[0]!.name : undefined,
    output: asObject(refTarget(op, OPERATION_ATTR_OUTPUT_REF)),
    many: op.attr(OPERATION_ATTR_MANY) === true,
    transitions,
    errors: kind === "command" ? stringsOf(op, OPERATION_ATTR_ERRORS) : [],
    permission: operationPermission(op),
    method,
    path,
  };
}

/**
 * The service modules of `root`, one per package that has a covered entity or a declared
 * operation the service covers, sorted by package.
 */
export function serviceModelOf(root: MetaRoot, opts: ServiceWalkOpts = {}): ServicePackage[] {
  const matches = opts.matches ?? (() => true);
  const settings = rulesSettingsOfModel(root);
  const guarded = apiGuardOf(root) === API_GUARD_REQUIRED;
  const claimed = claimedTransitions(root);
  const packages = new Map<string, { entities: ServiceEntity[]; operations: ServiceOperation[] }>();
  const bucket = (pkg: string) => {
    let b = packages.get(pkg);
    if (b === undefined) { b = { entities: [], operations: [] }; packages.set(pkg, b); }
    return b;
  };
  const covered = new Map<MetaData, ServiceEntity>();
  const relationMap = buildRelationMap(root);
  const tenantKey = tenantOfModel(root)?.keyField;
  const tenantId = tenantKey === undefined ? undefined : NUMBER_SUBTYPES.has(tenantKey.subType) ? "number" : "string";
  // A served report is read through its read model (its derived fields as real fields), the
  // object every other generator is handed; a report that is not served has no API.
  for (const obj of generatableObjects(root.children().filter(isMetaObject), root)) {
    if (!hasServiceOperations(obj) || !matches(obj)) continue;
    const shape = shapeOf(obj, root);
    const rules = shape.kind === "entity" ? entityRules(obj, claimed, settings) : { lifecycles: [], commands: [] };
    const keyField = shape.kind === "entity" ? serviceKeyField(obj)! : (itemRouteField(obj) ?? "id");
    const e: ServiceEntity = { obj, keyField, operations: serviceOperationNames(obj), ...shape, relations: relationsOf(obj, relationMap, root), ...rules, ...settingsShape(obj, root, shape.verbs, rules.commands) };
    covered.set(obj, e);
    bucket(effectivePackage(obj) ?? "").entities.push(e);
  }
  // One operation declared identically by two APIs (a versioned API) is one operation (O6). An
  // operation whose target has no derived operations (a composite key) has none either.
  // Operations owned by a library whose manifest declares a TypeScript runtime package are
  // included by default; service and route generators opt into skipping them so they do not emit
  // unused files when the library's runtime package already serves those operations.
  const runtimeLibraries = opts.skipRuntimeLibraryOperations === true
    ? libraryRuntimeByPackage(opts.libraries)
    : undefined;
  const callOnlyApis = opts.skipCallOnlyApis === true
    ? callOnlyApisOf(root, opts.libraries)
    : undefined;
  const warnedCallOnly = new Set<MetaData>();
  const seen = new Set<string>();
  for (const op of modelOperations(root)) {
    const api = op.parent;
    if (api !== undefined && callOnlyApis?.has(api)) {
      if (!warnedCallOnly.has(api)) {
        warnedCallOnly.add(api);
        opts.warn?.(
          `skipped "${api.resolutionKey()}": imported or library API called via grant.api and not named in @provides of any app in this project.`,
        );
      }
      continue;
    }
    const targetNode = operationTarget(op);
    const target = targetNode === undefined ? undefined : covered.get(targetNode);
    if (targetNode !== undefined && target === undefined) continue;
    const pkg = effectivePackageOf(topLevelNodeOf(op));
    if (runtimeLibraries?.has(pkg)) continue;
    const id = serviceOperationKey(pkg, op.name);
    if (seen.has(id)) continue;
    seen.add(id);
    bucket(pkg).operations.push(operationOf(op, target, settings));
  }
  return [...packages.keys()].sort().map((pkg) => {
    const { entities, operations } = packages.get(pkg)!;
    const permissions = new Set<string>();
    for (const e of entities) {
      if (guarded) {
        for (const v of e.verbs) permissions.add(crudPermission(e.obj, v));
        for (const r of e.relations) permissions.add(r.permission);
      }
      for (const c of e.commands) if (c.permission !== undefined) permissions.add(c.permission);
    }
    for (const o of operations) if (o.permission !== undefined) permissions.add(o.permission);
    const needsTenant =
      operations.length > 0 ||
      entities.some((e) => e.tenant !== undefined || e.relations.some((r) => r.junctionTenant !== undefined || r.targetTenant !== undefined));
    return { package: pkg, entities, operations, permissions: [...permissions].sort(), settings, guarded, rowCheck: rowCheckOn(root), tenantId: needsTenant ? tenantId : undefined };
  });
}

/** Every `@permission` a transition or operation at or below `node` declares. */
function declaredPermissionsOf(node: MetaData, out: Set<string>): void {
  if (node.type === TYPE_TRANSITION || node.type === TYPE_OPERATION) {
    const declared = node.attr(OPERATION_ATTR_PERMISSION);
    if (typeof declared === "string" && !isPublicPoint(node)) out.add(declared);
  }
  // ADR-0039: resolving; the names are a set, so an inherited member counted twice is one name.
  for (const child of node.children()) declaredPermissionsOf(child, out);
}

/**
 * Every permission of the whole model, sorted, once each: each declared `@permission`, each name a
 * point derives when it declares none, and under `api.guard: required` the names the derived
 * routes ask about.
 *
 * It takes no filter and reads no `tenancy`, on purpose: it holds at least every name
 * {@link serviceModelOf} gives a package, whichever objects a generator was narrowed to, and an
 * object `tenancy` does not classify is a problem for the generator that emits its data access.
 */
export function modelPermissionsOf(root: MetaRoot): string[] {
  const out = new Set<string>();
  declaredPermissionsOf(root, out);
  for (const pkg of rulesNamesOf(root)) for (const p of pkg.permissions) out.add(p);
  if (apiGuardOf(root) === API_GUARD_REQUIRED) {
    const relationMap = buildRelationMap(root);
    for (const obj of generatableObjects(root.children().filter(isMetaObject), root)) {
      if (!servesReadApi(obj)) continue;
      const composite = hasCompositeKey(obj);
      const verbs = hasServiceOperations(obj)
        ? shapeOf(obj, root).verbs
        : composite
          ? (declaresTphDiscriminator(obj) ? (["list"] as const) : (["list", "create"] as const))
          : DERIVED_OPERATIONS;
      const appendOnly = isAppendOnlyObject(obj);
      for (const v of verbs) if (!appendOnly || (v !== "update" && v !== "delete")) out.add(crudPermission(obj, v));
      if (!composite) {
        for (const r of relationMap.get(obj.name) ?? []) if (r.junction !== undefined) out.add(crudPermission(r.target, "list"));
      }
    }
  }
  return [...out].sort();
}

/** The service walk's key for one operation: its package and its name, case ignored (O6). */
export function serviceOperationKey(pkg: string, name: string): string {
  return `${pkg}\u0000${name.toLowerCase()}`;
}

/**
 * Every declaration of each declared operation, keyed by {@link serviceOperationKey}, in model
 * order. One operation two APIs declare identically (a versioned API) has two declarations and is
 * one service operation; the first names its route.
 */
export function operationDeclarations(root: MetaRoot): Map<string, MetaData[]> {
  const nodes = new Map<string, MetaData[]>();
  for (const node of modelOperations(root)) {
    const key = serviceOperationKey(effectivePackageOf(topLevelNodeOf(node)), node.name);
    nodes.set(key, [...(nodes.get(key) ?? []), node]);
  }
  return nodes;
}

/** Every node under `node`, depth first. */
function descendants(node: MetaData): MetaData[] {
  return node.children().flatMap((c) => [c, ...descendants(c)]);
}

/** The node `holder`'s reference attribute `attr` names, when it is one of `type`. */
function referenced(holder: MetaData, attr: string, type: string): MetaData | undefined {
  const raw = holder.attr(attr);
  if (typeof raw !== "string" || raw === "") return undefined;
  const node = lookupReference(holder, attr, raw, { targetType: type }).path?.at(-1);
  return node?.type === type ? node : undefined;
}

/** A child node's address: its top-level node's key, then each child name (`acme::shop::Shop.carrierKey`). */
function nodeAddress(node: MetaData): string {
  const names: string[] = [];
  let n = node;
  while (n.parent?.parent !== undefined) {
    names.unshift(n.name);
    n = n.parent;
  }
  return [n.resolutionKey(), ...names].join(".");
}

/**
 * The APIs some `grant.api` gives a role, each with the credentials its grants declare: a grant's
 * own `@credential`, else its role's, by address. A credential the model creates for its own role
 * is implied and has no node, so it names nothing here.
 */
export function grantedApis(root: MetaRoot): Map<MetaData, Set<string>> {
  const granted = new Map<MetaData, Set<string>>();
  for (const grant of descendants(root)) {
    if (grant.type !== TYPE_GRANT || grant.subType !== GRANT_SUBTYPE_API) continue;
    const api = referenced(grant, GRANT_ATTR_API, TYPE_API);
    if (api === undefined) continue;
    const credentials = granted.get(api) ?? new Set<string>();
    granted.set(api, credentials);
    const credential = referenced(grant, GRANT_ATTR_CREDENTIAL, TYPE_CREDENTIAL) ??
      (grant.parent === undefined ? undefined : referenced(grant.parent, ROLE_ATTR_CREDENTIAL, TYPE_CREDENTIAL));
    if (credential !== undefined) credentials.add(nodeAddress(credential));
  }
  return granted;
}

// ---------------------------------------------------------------------------
// API clients: one typed client per api.operational, over the routes the service serves
// ---------------------------------------------------------------------------

/** The folder a package's API clients go in, under the package's directory in either layout. */
export const CLIENT_DIR = "client";

/** One `api.operational`, as a caller of its routes sees it. */
export interface ApiClientModel {
  /** The `api.operational` node. */
  readonly api: MetaData;
  /** The API's name (`Notes`). */
  readonly name: string;
  /** The API's package, which is its operations' (`acme::notes`). */
  readonly package: string;
  /**
   * The operations it declares that the service routes serve, as the service walk resolved them:
   * the method, the path, the key, the input and the output are the routes' own. In model order.
   */
  readonly operations: readonly ServiceOperation[];
  /** The variable an app that calls the API reads its address from (`NOTES_ADDRESS`), as the names contract writes it. */
  readonly addressVariable: string;
  /** The variable that app reads the key it presents from (`NOTES_CREDENTIAL`), as the names contract writes it. */
  readonly credentialVariable: string;
  /** Some `grant.api` gives a role the API: a caller presents its key as a bearer token. */
  readonly bearer: boolean;
  /** The declared credentials the grants on the API name (`acme::shop::Shop.carrierKey`), sorted. */
  readonly credentials: readonly string[];
}

/**
 * The variable an app reads one output of an API it calls from: `<API>_<OUTPUT>`, the API's name in
 * upper snake case. The names contract (the delivery pack's `names.json`) names the same variables.
 */
export function apiVariableName(apiName: string, output: "address" | "credential"): string {
  return `${toSnakeCase(apiName).toUpperCase()}_${output.toUpperCase()}`;
}

export interface ApiClientWalkOpts extends ServiceWalkOpts {
  /**
   * Called for each operation of an `api.operational` that cannot be emitted in the client (other
   * than one whose target entity `matches` excluded), so `api-client` never drops an operation or
   * an API silently.
   */
  warn?: (msg: string) => void;
}

function clientOnlyTargetEntity(obj: MetaObject, keyField: string): ServiceEntity {
  return {
    obj,
    keyField,
    operations: serviceOperationNames(obj),
    verbs: [],
    kind: "entity",
    storage: obj,
    readView: false,
    path: restPath(obj),
    discriminator: undefined,
    hierarchy: [obj],
    relations: [],
    lifecycles: [],
    commands: [],
    tenant: undefined,
    appendOnly: isAppendOnlyObject(obj),
    refusedVerbs: [],
    refusedTransitions: [],
  };
}

function unemittableClientTargetReason(target: MetaObject): string {
  if (isAbstract(target)) return `target entity "${target.resolutionKey()}" is abstract and has no contract type`;
  const pkFields = getPkFields(target);
  if (pkFields.length > 1) {
    return `target entity "${target.resolutionKey()}" has a composite primary key (${pkFields.join(", ")}), which api-client does not support`;
  }
  if (target.primaryIdentity() === undefined) {
    return hasAnyRdbSource(target)
      ? `target entity "${target.resolutionKey()}" has no primary identity`
      : `target entity "${target.resolutionKey()}" has no primary identity and no relational source`;
  }
  if (serviceKeyField(target) === undefined) {
    return `target entity "${target.resolutionKey()}" has no single-field primary key`;
  }
  return `target entity "${target.resolutionKey()}" has no contract type (${noObjectContractReason(target)})`;
}

/**
 * The API clients of `root`: one per `api.operational` with at least one emittable operation, in
 * model order. Each operation covered by `serviceModelOf` uses the service walk's own record so
 * method, path and key agree with `service-routes`; an operation whose target entity has a
 * single-field primary key and a contract type without a relational table (such as a remote API
 * resource) is emitted on the same terms. Any operation that still cannot get a client is reported
 * through `opts.warn` naming the API, the operation and why.
 */
export function apiClientsOf(root: MetaRoot, opts: ApiClientWalkOpts = {}): ApiClientModel[] {
  const matches = opts.matches ?? (() => true);
  const settings = rulesSettingsOfModel(root);
  const served = new Map<string, ServiceOperation>();
  for (const pkg of serviceModelOf(root, opts)) {
    for (const op of pkg.operations) served.set(serviceOperationKey(pkg.package, op.name), op);
  }
  const clientTargets = new Map<MetaObject, ServiceEntity>();
  const clientOps = new Map<string, ServiceOperation>();
  const granted = grantedApis(root);
  const out: ApiClientModel[] = [];
  for (const api of root.children()) {
    if (api.type !== TYPE_API || api.subType !== API_SUBTYPE_OPERATIONAL) continue;
    const pkg = effectivePackageOf(api);
    const operations: ServiceOperation[] = [];
    const named = new Set<string>();
    for (const node of api.children()) {
      if (node.type !== TYPE_OPERATION) continue;
      const key = serviceOperationKey(pkg, node.name);
      // One operation declared twice in one API merges: it is one method.
      if (named.has(key)) continue;
      let op = served.get(key) ?? clientOps.get(key);
      if (op === undefined) {
        const targetNode = operationTarget(node);
        if (targetNode === undefined || !isMetaObject(targetNode)) continue;
        if (!matches(targetNode)) continue;
        const keyField = serviceKeyField(targetNode);
        if (!hasObjectContract(targetNode) || keyField === undefined) {
          opts.warn?.(
            `api-client: skipped operation "${node.name}" of API "${api.name}": ${unemittableClientTargetReason(targetNode)}.`,
          );
          continue;
        }
        let target = clientTargets.get(targetNode);
        if (target === undefined) {
          target = clientOnlyTargetEntity(targetNode, keyField);
          clientTargets.set(targetNode, target);
        }
        op = operationOf(node, target, settings);
        clientOps.set(key, op);
      }
      if (op.output !== undefined && op.output.subType !== OBJECT_SUBTYPE_VALUE && !hasObjectContract(op.output)) {
        opts.warn?.(
          `api-client: skipped operation "${node.name}" of API "${api.name}": output "${op.output.resolutionKey()}" has no contract type (${noObjectContractReason(op.output)}).`,
        );
        continue;
      }
      named.add(key);
      operations.push(op);
    }
    if (operations.length === 0) continue;
    const credentials = granted.get(api);
    out.push({
      api,
      name: api.name,
      package: pkg,
      operations,
      addressVariable: apiVariableName(api.name, "address"),
      credentialVariable: apiVariableName(api.name, "credential"),
      bearer: credentials !== undefined,
      credentials: credentials === undefined ? [] : [...credentials].sort() /* code-unit order */,
    });
  }
  return out;
}

/** The name of an API's client type: the API's name, PascalCase, plus `Client` (`NotesClient`). */
export function apiClientTypeName(apiName: string): string {
  return `${toPascalCase(apiName)}Client`;
}

/** The factory that builds an API's client: `create<Type>` (`createNotesClient`). */
export function apiClientFactoryName(apiName: string): string {
  return `create${apiClientTypeName(apiName)}`;
}

/** Where API `apiName` of package `pkg`'s client goes, relative to the target's outDir: `<pkg>/client/<Type>.ts`. */
export function apiClientPath(pkg: string, apiName: string): string {
  const dir = packageToPath(pkg);
  const file = `${apiClientTypeName(apiName)}.ts`;
  return dir === "" ? `${CLIENT_DIR}/${file}` : `${dir}/${CLIENT_DIR}/${file}`;
}

/** Where a file of package `pkg`'s service module goes, relative to the target's outDir. */
/** How a member of an operation's input is read from a query string (runtime-ts `QueryMemberKind`). */
export type QueryMemberKind = "number" | "boolean" | "json" | "string" | "number[]" | "boolean[]" | "json[]" | "string[]";

const NUMBER_SUBTYPES: ReadonlySet<string> = new Set([
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT,
]);

/**
 * The members of an operation's input that a query string cannot carry as a lone string, each with
 * the kind a GET or DELETE transport reads it as before the input schema checks it, in declaration
 * order: a number subtype as a number, a boolean as a boolean, an object, a map or a jsonb bag as its
 * JSON text, and an array member as every occurrence of its key. A string-typed member (a string,
 * a decimal, a date, an enum and the rest) is read as it is, and is not listed.
 */
export function queryMemberKinds(input: MetaObject): Array<readonly [string, QueryMemberKind]> {
  const out: Array<readonly [string, QueryMemberKind]> = [];
  // Resolving fields: an input member inherited through `extends` is read like any other (ADR-0039).
  for (const f of input.fields()) {
    const json = f.subType === FIELD_SUBTYPE_OBJECT || f.subType === FIELD_SUBTYPE_MAP || f.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB;
    const base = json ? "json" : NUMBER_SUBTYPES.has(f.subType) ? "number" : f.subType === FIELD_SUBTYPE_BOOLEAN ? "boolean" : "string";
    const array = f.resolvedIsArray() && f.subType !== FIELD_SUBTYPE_MAP;
    if (array) out.push([f.name, `${base}[]` as QueryMemberKind]);
    else if (base !== "string") out.push([f.name, base as QueryMemberKind]);
  }
  return out;
}

export function servicePath(pkg: string, file: string): string {
  const dir = packageToPath(pkg);
  return dir === "" ? `${SERVICE_DIR}/${file}` : `${dir}/${SERVICE_DIR}/${file}`;
}

/** The name of package `pkg`'s service type: its last segment, PascalCase, plus `Service`
 *  (`acme::purchasing` → `PurchasingService`, `acme::purchase_orders` → `PurchaseOrdersService`);
 *  the root package's is `ModelService`. */
export function serviceTypeName(pkg: string): string {
  const segments = pkg.split("::").filter((s) => s !== "");
  const last = segments[segments.length - 1];
  return `${last === undefined ? "Model" : toPascalCase(toCamelCase(last))}Service`;
}

/** The factory that builds package `pkg`'s service: `create<Type>`. */
export function serviceFactoryName(pkg: string): string {
  return `create${serviceTypeName(pkg)}`;
}

/** The Fastify plugin that mounts package `pkg`'s service routes: `<type, first letter lowered>Routes`. */
export function serviceRoutesName(pkg: string): string {
  const type = serviceTypeName(pkg);
  return `${type.charAt(0).toLowerCase()}${type.slice(1)}Routes`;
}

/** The folder a package's thin transport goes in (ADR-0067 layer 5): its own, beside the service
 *  module's, so each generator owns the paths it writes. */
export const TRANSPORT_DIR = "transport";

/** The Fastify transport's file in {@link TRANSPORT_DIR}. */
export const FASTIFY_TRANSPORT_FILE = "fastify.ts";

/** Where package `pkg`'s Fastify transport goes, relative to the target's outDir. */
export function fastifyTransportPath(pkg: string): string {
  const dir = packageToPath(pkg);
  return dir === "" ? `${TRANSPORT_DIR}/${FASTIFY_TRANSPORT_FILE}` : `${dir}/${TRANSPORT_DIR}/${FASTIFY_TRANSPORT_FILE}`;
}

/** The function that mounts package `pkg`'s service routes on a Hono app: `<type, first letter lowered>HonoRoutes`. */
export function serviceHonoRoutesName(pkg: string): string {
  const type = serviceTypeName(pkg);
  return `${type.charAt(0).toLowerCase()}${type.slice(1)}HonoRoutes`;
}

/** The Hono transport's file in {@link TRANSPORT_DIR}. */
export const HONO_TRANSPORT_FILE = "hono.ts";

/** Where package `pkg`'s Hono transport goes, relative to the target's outDir. */
export function honoTransportPath(pkg: string): string {
  const dir = packageToPath(pkg);
  return dir === "" ? `${TRANSPORT_DIR}/${HONO_TRANSPORT_FILE}` : `${dir}/${TRANSPORT_DIR}/${HONO_TRANSPORT_FILE}`;
}

/**
 * The import specifier of a runtime module, as seen from the generated file at `fromFile`
 * (relative to the target's outDir). The service and transport files sit one folder below their
 * package's directory in either layout, so a relative `httpRuntimeImport` (an owned copy, ADR-0034
 * Amendment 3) is resolved from the file itself rather than from the package directory.
 */
export function runtimeSpecifierFrom(
  fromFile: string,
  module: HttpRuntimeModule,
  ctx: { httpRuntimeImport?: string | undefined; extStyle: ExtStyle },
): string {
  const entry = HTTP_RUNTIME_MODULES[module];
  const base = ctx.httpRuntimeImport?.replace(/\/$/, "");
  if (base === undefined || base === HTTP_RUNTIME_PACKAGE) return `${HTTP_RUNTIME_PACKAGE}/${entry.subpath}`;
  if (base.startsWith("./") || base.startsWith("../")) {
    return contractSpecifier(fromFile, posix.normalize(`${base}/${entry.file}.ts`), ctx.extStyle);
  }
  return ctx.extStyle === "js" ? `${base}/${entry.file}.js` : `${base}/${entry.file}`;
}

/**
 * Which objects a service-layer generator covers: its own `filter` and the run's selection, and
 * only those whose entity module (the Drizzle table or view the service imports) this run emits.
 * An object another generator's filter kept out of the entity modules would import a file nothing
 * writes (`TS2307`), so it is skipped with a run warning naming the object and both remedies.
 */
export function serviceMatcher(ctx: GenContext, generator: string): (obj: MetaData) => boolean {
  const warned = new Set<string>();
  return (obj: MetaData): boolean => {
    if (!isMetaObject(obj) || !ctx.matches(obj) || !(ctx.selected?.(obj) ?? true)) return false;
    if (ctx.entityModuleCovers === undefined || ctx.entityModuleCovers(obj)) return true;
    if (hasServiceOperations(obj) && !warned.has(obj.resolutionKey())) {
      warned.add(obj.resolutionKey());
      ctx.warn?.(
        `${generator}: skipped "${obj.resolutionKey()}": no generator in this run emits its entity module, which the service imports. ` +
          `Widen the entity-module generator's filter to include it, or narrow this generator's filter to exclude it.`,
      );
    }
    return false;
  };
}

/**
 * The render context a service-layer generator runs with. Refused when the run supplies none, or
 * when the generator writes to another target than the entity module: the service and transport
 * files import the entity module and the contract types by a relative path.
 */
export function serviceRenderContext(ctx: GenContext, generator: string, runtimeImport: string | undefined): RenderContext {
  const rc = ctx.renderContext;
  if (!rc) throw new Error(`${generator}: renderContext is required (provided by runGen)`);
  if (rc.selfTarget.name !== rc.entityModuleTarget.name) {
    throw new Error(`${generator}: write it to the entity module's target ("${rc.entityModuleTarget.name}"), not "${rc.selfTarget.name}"`);
  }
  return runtimeImport === undefined ? rc : { ...rc, httpRuntimeImport: runtimeImport };
}
